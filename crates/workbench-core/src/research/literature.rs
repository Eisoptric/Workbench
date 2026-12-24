//! Bibliographic lookups, for the person's library and for the assistant: searches at arXiv, OpenAlex, Semantic Scholar or
//! Crossref, and whether a reference exists. Only the words searched for or the identifier leave this computer, to one of
//! those fixed addresses, and only bibliographic fields come back: text, never markup, and no address a service names.
use std::sync::LazyLock;
use std::time::{Duration, Instant};

use regex::Regex;
use serde_json::{Value, json};
use workbench_domain::context::{RESULT_CHARS, shares};
use workbench_domain::js;
use workbench_telemetry::network::{SendNoted, client_builder};

use crate::records::text;
use crate::{CoreError, Kernel};

/// The most papers one search asks a service for.
const MOST_FOUND: usize = 40;
/// How many the assistant gets when it does not say, and at most.
const USUAL_FOUND: u64 = 8;
const MOST_TOLD: u64 = 20;
/// The longest an abstract is kept.
const ABSTRACT_KEPT: usize = 4_000;
/// How long an answer to the assistant is at most: it is sent whole to every model.
const TOLD: usize = RESULT_CHARS - 200;
/// The most authors of a paper that the assistant is told, and the most when there are many papers.
const AUTHORS_TOLD: usize = 8;
const AUTHORS_OF_MANY: usize = 3;
/// How many references one check takes.
const MOST_CHECKED: usize = 20;
/// After how many lookups in a row without an answer a check asks no more.
const MOST_UNANSWERED: usize = 2;
/// The longest answer read from a service.
const LARGEST_ANSWER: usize = 2_000_000;

/// An arXiv identifier, new (`2211.00593`) or old (`cond-mat/0207270`), after what says it is one: arXiv's name, one of its
/// addresses, or the DOI it gives its papers, which is registered with DataCite and not with Crossref.
static ARXIV_NAMED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)(?:arxiv(?:\.org/(?:abs|pdf|html|ps|format)/|\s*[:.]?\s*)|huggingface\.co/papers/)(\d{4}\.\d{4,5}|[a-z-]+(?:\.[a-z]{2})?/\d{7})(?:[^\d]|$)",
    )
    .expect("this pattern is valid")
});
/// The same when it is all there is.
static ARXIV_ALONE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\s*\[?(\d{4}\.\d{4,5}|[a-z-]+(?:\.[A-Z]{2})?/\d{7})(?:v\d+)?[\s.,;\]]*$")
        .expect("this pattern is valid")
});
/// A DOI anywhere in what is given.
static DOI: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\b10\.\d{4,9}/\S+").expect("this pattern is valid"));
static ENTRY: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?s)<entry\b[^>]*>(.*?)</entry>").expect("this pattern is valid")
});
/// The tags that titles and abstracts come with: those of HTML that dress text, those of formulas, and any with a prefix, such
/// as `jats:p`. Not every `<` opens one: "errors of <1% for models with >99%".
static MARKUP: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?is)</?(?:[a-z][\w-]*:[a-z][\w-]*|p|br|b|i|u|em|strong|italic|bold|sub|sup|sc|scp|small|span|div|a|h[1-6]|ul|ol|li|tt|code|font|title|sec|inline-formula|tex-math|alternatives|math|m(?:row|i|o|n|sub|sup|subsup|frac|text|sqrt|over|under|space|style|table|tr|td|fenced|stack))(?:\s+[\w:-]+\s*=\s*(?:\x22[^\x22]*\x22|'[^']*'|[^\s<>]+))*\s*/?>",
    )
    .expect("this pattern is valid")
});
static CHARACTER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos));")
        .expect("this pattern is valid")
});

/// Text without markup, its character references written out and its white space evened.
fn plain(markup: &str) -> String {
    let words = MARKUP.replace_all(markup, " ");
    let read = CHARACTER.replace_all(&words, |found: &regex::Captures<'_>| {
        let code = |at: usize, base: u32| {
            found
                .get(at)
                .and_then(|digits| u32::from_str_radix(digits.as_str(), base).ok())
                .and_then(char::from_u32)
        };
        match found.get(3).map(|name| name.as_str()) {
            Some("amp") => "&".to_owned(),
            Some("lt") => "<".to_owned(),
            Some("gt") => ">".to_owned(),
            Some("quot") => "\"".to_owned(),
            Some(_) => "'".to_owned(),
            None => code(1, 10)
                .or_else(|| code(2, 16))
                .map(String::from)
                .unwrap_or_default(),
        }
    });
    read.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The arXiv identifier in what is given, written any of the ways papers do, as the identifier alone.
fn arxiv_id(given: &str) -> Option<String> {
    ARXIV_NAMED
        .captures(given)
        .or_else(|| ARXIV_ALONE.captures(given))
        .map(|found| found[1].to_owned())
}

/// The DOI in what is given, without an address before it or the marks of a sentence after it.
fn doi_in(given: &str) -> Option<&str> {
    let mut doi = DOI.find(given)?.as_str();
    // Chinese text goes on right after it, with marks and brackets of its own.
    let foreign = |letter: char| matches!(letter, '\u{3000}'..='\u{303f}' | '\u{3400}'..='\u{9fff}' | '\u{ff00}'..='\u{ffef}');
    if let Some(end) = doi.find(foreign) {
        doi = &doi[..end];
    }
    loop {
        let shorter = doi.trim_end_matches(['.', ',', ';', ':', '"', '\'', '/', '”', '。', '，']);
        // A bracket that closes one of its own is part of it: `10.1016/S0140-6736(05)`.
        let shorter = [('(', ')'), ('[', ']'), ('<', '>'), ('{', '}')]
            .into_iter()
            .find(|(open, close)| {
                shorter.ends_with(*close)
                    && shorter.matches(*close).count() > shorter.matches(*open).count()
            })
            .map_or(shorter, |_| &shorter[..shorter.len() - 1]);
        if shorter == doi {
            return Some(doi);
        }
        doi = shorter;
    }
}

/// One paper as every service's answer is told: what it is and where it is found. The link is made from its identifier.
fn paper(
    title: &str,
    authors: &[String],
    year: &str,
    venue: &str,
    doi: &str,
    arxiv: Option<&str>,
) -> Value {
    let arxiv = arxiv.map(str::to_owned).or_else(|| arxiv_id(doi));
    let url = match (&arxiv, doi) {
        (Some(id), _) => format!("https://arxiv.org/abs/{id}"),
        (None, "") => String::new(),
        (None, doi) => format!("https://doi.org/{doi}"),
    };
    let mut found = json!({
        "title": plain(title),
        "doi": doi,
        "authors": authors.join(" and "),
        "year": year,
        "venue": venue,
    });
    if let Some(id) = arxiv {
        found["arxivId"] = json!(id);
    }
    if !url.is_empty() {
        found["url"] = json!(url);
    }
    found
}

/// Adds the abstract, and how often the paper is cited, where the service says so.
fn described(mut paper: Value, about: Option<&str>, cited: Option<u64>) -> Value {
    if let Some(about) = about.map(plain).filter(|about| !about.is_empty()) {
        paper["abstract"] = json!(js::prefix(&about, ABSTRACT_KEPT));
    }
    if let Some(cited) = cited {
        paper["citedBy"] = json!(cited);
    }
    paper
}

/// The words or the identifier of a lookup, which may not be empty, long or hold control characters.
fn checked_query(query: &str) -> Result<&str, CoreError> {
    let query = query.trim();
    if query.is_empty() || query.len() > 512 || query.chars().any(char::is_control) {
        return Err(CoreError::new(
            400,
            "Enter a title or DOI of at most 512 bytes.",
        ));
    }
    Ok(query)
}

/// The most words and phrases of a query that arXiv is asked for.
const MOST_TERMS: usize = 16;

/// Words as arXiv searches for them: all of them, each anywhere in a paper, or as AND, OR, ANDNOT and brackets between them
/// say. A query that names fields itself (`ti:`, `au:`, `abs:`, `cat:`) is sent as it is. With `since`, only papers from that
/// year on.
fn arxiv_query(query: &str, since: Option<u64>) -> String {
    static FIELD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?:^|[\s(])(?:ti|au|abs|co|jr|cat|rn|id|all):").expect("this pattern is valid")
    });
    static TERM: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#""[^"]+"|[()]|[^\s"()]+"#).expect("this pattern is valid"));
    let asked = if FIELD.is_match(query) {
        query.to_owned()
    } else {
        let terms: Vec<&str> = TERM.find_iter(query).map(|term| term.as_str()).collect();
        joined_terms(&terms).unwrap_or_else(|| {
            let words = terms
                .iter()
                .filter(|term| !matches!(**term, "(" | ")" | "AND" | "OR" | "NOT" | "ANDNOT"));
            let words: Vec<String> = words
                .take(MOST_TERMS)
                .map(|word| format!("all:{word}"))
                .collect();
            words.join(" AND ")
        })
    };
    match since {
        Some(year) => format!("({asked}) AND submittedDate:[{year:04}01010000 TO 999912312359]"),
        None => asked,
    }
}

/// The terms of a query with what stands between them, or nothing when they make no sense together.
fn joined_terms(terms: &[&str]) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    let mut open = 0_u32;
    let mut words = 0;
    // Whether a word, or a bracket that closed, stands before.
    let mut after_one = false;
    for term in terms {
        match *term {
            "AND" | "OR" | "NOT" | "ANDNOT" => {
                if !after_one {
                    return None;
                }
                parts.push(if *term == "NOT" { "ANDNOT" } else { term }.to_owned());
                after_one = false;
            }
            ")" => {
                if !after_one {
                    return None;
                }
                open = open.checked_sub(1)?;
                parts.push(")".to_owned());
            }
            _ => {
                if after_one {
                    parts.push("AND".to_owned());
                }
                after_one = *term != "(";
                if after_one {
                    words += 1;
                    parts.push(format!("all:{term}"));
                } else {
                    open += 1;
                    parts.push("(".to_owned());
                }
            }
        }
    }
    let whole = after_one && open == 0 && (1..=MOST_TERMS).contains(&words);
    whole.then(|| parts.join(" ").replace("( ", "(").replace(" )", ")"))
}

/// The services' addresses: their own, or one on this computer that stands in for all of them in a test.
fn service(host: &str, path: &str) -> url::Url {
    let base = std::env::var("WORKBENCH_LITERATURE_BASE")
        .ok()
        .filter(|base| base.starts_with("http://127.0.0.1:"))
        .map_or_else(
            || format!("https://{host}"),
            |base| format!("{}/{host}", base.trim_end_matches('/')),
        );
    url::Url::parse(&format!("{base}{path}")).expect("a fixed bibliographic address")
}

/// The address that asks one service for papers with these words, of any year or from one on. No part of a query can name
/// another.
fn search_url(
    query: &str,
    source: &str,
    found: usize,
    since: Option<u64>,
) -> Result<url::Url, CoreError> {
    let query = checked_query(query)?;
    let count = found.to_string();
    let terms = arxiv_query(query, since);
    let (mut url, params) = match source {
        "crossref" => (
            service("api.crossref.org", "/works"),
            vec![
                ("query.bibliographic", query),
                ("rows", &count),
                (
                    "select",
                    "DOI,title,subtitle,author,published,container-title,abstract,is-referenced-by-count",
                ),
            ],
        ),
        "openalex" => (
            service("api.openalex.org", "/works"),
            vec![
                ("search", query),
                ("per_page", &count),
                (
                    "select",
                    "id,doi,title,publication_year,authorships,primary_location,cited_by_count,abstract_inverted_index",
                ),
            ],
        ),
        "semantic" => (
            service("api.semanticscholar.org", "/graph/v1/paper/search"),
            vec![
                ("query", query),
                ("limit", &count),
                (
                    "fields",
                    "title,externalIds,year,authors,venue,abstract,citationCount",
                ),
            ],
        ),
        "arxiv" => (
            service("export.arxiv.org", "/api/query"),
            vec![
                ("search_query", terms.as_str()),
                ("max_results", &count),
                ("sortBy", "relevance"),
            ],
        ),
        _ => return Err(CoreError::new(400, "Unknown literature provider.")),
    };
    url.query_pairs_mut().extend_pairs(params);
    let years = since.and_then(|year| {
        Some(match source {
            "crossref" => ("filter", format!("from-pub-date:{year:04}")),
            "openalex" => ("filter", format!("from_publication_date:{year:04}-01-01")),
            "semantic" => ("year", format!("{year:04}-")),
            _ => return None,
        })
    });
    if let Some((name, value)) = years {
        url.query_pairs_mut().append_pair(name, &value);
    }
    Ok(url)
}

/// The address that asks a registry what a DOI is.
fn doi_url(host: &str, path: &str, doi: &str) -> Result<url::Url, CoreError> {
    let doi = checked_query(doi)?;
    if !doi.starts_with("10.") || !doi.contains('/') || doi.chars().any(char::is_whitespace) {
        return Err(CoreError::new(400, "Enter a DOI beginning with 10."));
    }
    let mut url = service(host, path);
    url.path_segments_mut().expect("HTTPS base").push(doi);
    Ok(url)
}

/// Crossref's works as papers.
fn crossref_entries(works: &[Value]) -> Vec<Value> {
    let named = |work: &Value| -> Vec<String> {
        work["author"]
            .as_array()
            .into_iter()
            .flatten()
            .take(100)
            .filter_map(|author| {
                let family = author["family"]
                    .as_str()
                    .or_else(|| author["name"].as_str())?;
                let given = author["given"].as_str().unwrap_or_default();
                Some(format!("{given} {family}").trim().to_owned())
            })
            .collect()
    };
    works
        .iter()
        .filter_map(|work| {
            let title = work["title"][0].as_str()?;
            // Some works keep what follows the colon in a field of its own.
            let title = match work["subtitle"][0].as_str().map(str::trim) {
                Some(rest) if !rest.is_empty() && !title.contains(rest) => {
                    format!("{}: {rest}", title.trim_end_matches([':', ' ']))
                }
                _ => title.to_owned(),
            };
            let found = paper(
                &title,
                &named(work),
                &year_of(&work["published"]["date-parts"][0][0]),
                work["container-title"][0].as_str().unwrap_or_default(),
                work["DOI"].as_str()?,
                None,
            );
            Some(described(
                found,
                work["abstract"].as_str(),
                work["is-referenced-by-count"].as_u64(),
            ))
        })
        .collect()
}

/// A year as text, or nothing.
fn year_of(year: &Value) -> String {
    year.as_u64()
        .map(|year| year.to_string())
        .unwrap_or_default()
}

/// OpenAlex gives an abstract as the places each word stands at.
fn ordered(index: &Value) -> Option<String> {
    let mut words: Vec<(u64, &str)> = index
        .as_object()?
        .iter()
        .flat_map(|(word, places)| {
            places
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(move |place| Some((place.as_u64()?, word.as_str())))
        })
        .collect();
    words.sort_unstable();
    Some(
        words
            .into_iter()
            .map(|(_, word)| word)
            .collect::<Vec<_>>()
            .join(" "),
    )
}

/// OpenAlex's or Semantic Scholar's answer as papers. A missing DOI stays missing.
fn other_entries(body: &Value, source: &str) -> Vec<Value> {
    let alex = source == "openalex";
    let listed = |value: &Value| value.as_array().cloned().unwrap_or_default();
    listed(&body[if alex { "results" } else { "data" }])
        .iter()
        .filter_map(|work| {
            let title = work["title"]
                .as_str()
                .filter(|title| !title.trim().is_empty())?;
            let authors: Vec<String> = listed(&work[if alex { "authorships" } else { "authors" }])
                .iter()
                .take(100)
                .filter_map(|author| {
                    let name = if alex {
                        &author["author"]["display_name"]
                    } else {
                        &author["name"]
                    };
                    name.as_str().map(str::to_owned)
                })
                .collect();
            let found = if alex {
                paper(
                    title,
                    &authors,
                    &year_of(&work["publication_year"]),
                    work["primary_location"]["source"]["display_name"]
                        .as_str()
                        .unwrap_or_default(),
                    doi_in(work["doi"].as_str().unwrap_or_default()).unwrap_or_default(),
                    None,
                )
            } else {
                let ids = &work["externalIds"];
                paper(
                    title,
                    &authors,
                    &year_of(&work["year"]),
                    work["venue"].as_str().unwrap_or_default(),
                    ids["DOI"].as_str().unwrap_or_default(),
                    ids["ArXiv"].as_str().and_then(arxiv_id).as_deref(),
                )
            };
            Some(if alex {
                let about = ordered(&work["abstract_inverted_index"]);
                described(found, about.as_deref(), work["cited_by_count"].as_u64())
            } else {
                described(
                    found,
                    work["abstract"].as_str(),
                    work["citationCount"].as_u64(),
                )
            })
        })
        .collect()
}

/// arXiv's answer, an Atom feed, as papers. Only these few fields are taken from it, as text; nothing in it is rendered or
/// followed.
fn arxiv_entries(feed: &str) -> Result<Vec<Value>, CoreError> {
    if feed.to_ascii_lowercase().contains("<!doctype") {
        return Err(CoreError::new(502, "Unexpected Atom declaration"));
    }
    // A page that says it is busy is no answer, and does not mean that there is no such paper.
    if !feed.contains("<feed") {
        return Err(CoreError::new(
            502,
            "arXiv did not answer with papers. Try again later.",
        ));
    }
    let written = |entry: &str, name: &str| -> Vec<String> {
        Regex::new(&format!(
            r"(?s)<(?:\w+:)?{name}\b[^>]*>(.*?)</(?:\w+:)?{name}>"
        ))
        .expect("the name is one of ours")
        .captures_iter(entry)
        .map(|found| found[1].to_owned())
        .collect()
    };
    let field = |entry: &str, name: &str| -> Vec<String> {
        written(entry, name)
            .iter()
            .map(|field| plain(field))
            .collect()
    };
    let mut papers = Vec::new();
    for entry in ENTRY.captures_iter(feed).take(MOST_FOUND) {
        let first = |name: &str| {
            field(&entry[1], name)
                .into_iter()
                .next()
                .unwrap_or_default()
        };
        let id = first("id");
        // arXiv tells an error as an entry of its own.
        if id.contains("/api/errors") {
            return Err(CoreError::new(400, format!("arXiv: {}", first("summary"))));
        }
        let Some(id) = arxiv_id(&id) else { continue };
        let year: String = first("published").chars().take(4).collect();
        let doi = first("doi");
        let venue = Some(first("journal_ref"))
            .filter(|venue| !venue.is_empty())
            .unwrap_or_else(|| format!("arXiv {id}"));
        // These two are made plain once, where every service's are: a second time would take "<1%" for a tag.
        let as_written = |name: &str| {
            let fields = written(&entry[1], name);
            fields.into_iter().next().unwrap_or_default()
        };
        let found = paper(
            &as_written("title"),
            &field(&entry[1], "name"),
            &year,
            &venue,
            doi_in(&doi).unwrap_or_default(),
            Some(&id),
        );
        papers.push(described(found, Some(&as_written("summary")), None));
    }
    Ok(papers)
}

/// DataCite's record of a DOI as a paper: preprints, data sets and programs that Crossref does not have.
fn datacite_entry(body: &Value) -> Option<Value> {
    let work = &body["data"]["attributes"];
    let authors: Vec<String> = work["creators"]
        .as_array()
        .into_iter()
        .flatten()
        .take(100)
        .filter_map(|creator| creator["name"].as_str().map(str::to_owned))
        .collect();
    let about = work["descriptions"][0]["description"].as_str();
    let found = paper(
        work["titles"][0]["title"].as_str()?,
        &authors,
        &year_of(&work["publicationYear"]),
        work["publisher"]
            .as_str()
            .or_else(|| work["publisher"]["name"].as_str())
            .unwrap_or_default(),
        work["doi"].as_str()?,
        None,
    );
    Some(described(found, about, None))
}

/// A title without what editions of it differ in: case, punctuation and spacing.
fn title_key(title: &str) -> String {
    title
        .chars()
        .filter(|character| character.is_alphanumeric())
        .flat_map(char::to_lowercase)
        .collect()
}

/// The shortest a title's first part can be to stand for it.
const TITLE_SHORT: usize = 8;

/// Whether a paper goes by this title, or by its part before the colon, as titles are often cited.
fn goes_by(paper: &Value, title: &str) -> bool {
    let wanted = title_key(title);
    let whole = text(paper, "title");
    title_key(whole) == wanted
        || (wanted.chars().count() >= TITLE_SHORT
            && whole
                .split_once(": ")
                .is_some_and(|(first, _)| title_key(first) == wanted))
}

/// A paper's authors, the first `most` of them by name.
fn authors_told(paper: &mut Value, most: usize) {
    let names: Vec<&str> = text(paper, "authors").split(" and ").collect();
    if names.len() > most {
        let told = format!(
            "{} and {} others",
            names[..most].join(" and "),
            names.len() - most
        );
        paper["authors"] = json!(told);
    }
}

/// Respect the registry's delay. Return to the caller instead of retrying early on a long or dated Retry-After.
fn backoff(status: u16, after: Option<&str>, attempt: u32) -> Option<Duration> {
    if !matches!(status, 429 | 502 | 503 | 504) || attempt >= 4 {
        return None;
    }
    let seconds = match after {
        Some(value) => value.trim().parse::<u64>().ok()?.max(1),
        None => 2 << attempt,
    };
    (seconds <= 30).then(|| {
        Duration::from_secs(seconds)
            + Duration::from_millis(u64::from(std::process::id()) * 137 % 997)
    })
}

/// arXiv asks for at most one request in three seconds.
const ARXIV_APART: Duration = Duration::from_secs(3);

/// One in-flight lookup per service. Other projects share its cooldown instead of retrying in a burst.
async fn fetch(client: &reqwest::Client, url: url::Url) -> Result<reqwest::Response, CoreError> {
    /// When a service was last asked.
    type Gate = tokio::sync::Mutex<Option<Instant>>;
    static ARXIV: Gate = Gate::const_new(None);
    static CROSSREF: Gate = Gate::const_new(None);
    static OPENALEX: Gate = Gate::const_new(None);
    static SEMANTIC: Gate = Gate::const_new(None);
    static OTHERS: Gate = Gate::const_new(None);
    let gate = match url.host_str() {
        Some("export.arxiv.org") => &ARXIV,
        Some("api.crossref.org") => &CROSSREF,
        Some("api.openalex.org") => &OPENALEX,
        Some("api.semanticscholar.org") => &SEMANTIC,
        _ => &OTHERS,
    };
    let mut last = gate.lock().await;
    if url.host_str() == Some("export.arxiv.org")
        && let Some(last) = *last
    {
        tokio::time::sleep(ARXIV_APART.saturating_sub(last.elapsed())).await;
    }
    let mut attempt = 0;
    loop {
        *last = Some(Instant::now());
        let reply = client
            .get(url.clone())
            .header(
                "User-Agent",
                "Eisoptric-Workbench/1 (https://eisoptric.com)",
            )
            .send_noted_alone()
            .await
            .map_err(|_| {
                CoreError::new(502, "Literature service did not answer. Try again later.")
            })?;
        let after = reply
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(|v| v.to_str().ok());
        let Some(delay) = backoff(reply.status().as_u16(), after, attempt) else {
            return Ok(reply);
        };
        drop(reply);
        tokio::time::sleep(delay).await;
        attempt += 1;
    }
}

impl Kernel {
    /// Searches or checks one identifier for the person's library.
    pub async fn research_literature(
        &self,
        project: &str,
        input: &Value,
    ) -> Result<Value, CoreError> {
        self.workdir(project)?;
        let query = text(input, "query");
        let items = if input["exact"] == true {
            self.registered(query).await?.into_iter().collect()
        } else {
            let source = input["source"].as_str().unwrap_or("crossref");
            let found = if source == "crossref" { 10 } else { MOST_FOUND };
            self.papers(query, source, found, None).await?
        };
        Ok(json!({ "items": items }))
    }

    /// Finds papers for the assistant, or checks references it means to cite.
    pub(super) async fn research_papers(&self, arguments: &Value) -> Result<Value, String> {
        let told = |error: CoreError| error.message;
        match text(arguments, "action") {
            "search" => {
                let source = Some(text(arguments, "source"))
                    .filter(|source| !source.is_empty())
                    .unwrap_or("arxiv");
                let limit = arguments["limit"]
                    .as_u64()
                    .unwrap_or(USUAL_FOUND)
                    .clamp(1, MOST_TOLD);
                let since = arguments["since"].as_u64();
                let mut papers = self
                    .papers(text(arguments, "query"), source, MOST_TOLD as usize, since)
                    .await
                    .map_err(told)?;
                if let Some(since) = since {
                    papers.retain(|paper| {
                        text(paper, "year")
                            .parse::<u64>()
                            .is_ok_and(|year| year >= since)
                    });
                }
                papers.truncate(limit as usize);
                Ok(json!({ "source": source, "items": told_whole(papers) }))
            }
            "check" => {
                let references: Vec<&str> = arguments["references"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .collect();
                if references.is_empty() || references.len() > MOST_CHECKED {
                    return Err(format!(
                        "Give 1 to {MOST_CHECKED} \"references\", each a DOI, an arXiv id or a title."
                    ));
                }
                // arXiv is asked for all of its own at once, as it wants few requests.
                let ids: Vec<String> = references
                    .iter()
                    .filter_map(|given| arxiv_id(given))
                    .collect();
                let preprints = if ids.is_empty() {
                    Ok(Vec::new())
                } else {
                    self.preprints(&ids).await.map_err(told)
                };
                let mut items = Vec::new();
                // How many lookups in a row a service did not answer: one that is busy takes half a minute to say so.
                let mut unanswered = 0;
                for reference in references {
                    if unanswered >= MOST_UNANSWERED && arxiv_id(reference).is_none() {
                        let reason = "Not looked up, as the services did not answer for the ones before. Try again later.";
                        items.push(told_of(reference, Err(reason.to_owned())));
                        continue;
                    }
                    let found = match arxiv_id(reference) {
                        Some(id) => told_of(
                            reference,
                            preprints.clone().map(|papers| {
                                papers.into_iter().find(|paper| paper["arxivId"] == id)
                            }),
                        ),
                        None => self.checked_reference(reference).await,
                    };
                    let silent = found["exists"].is_null() && found.get("closest").is_none();
                    unanswered = if silent { unanswered + 1 } else { 0 };
                    items.push(found);
                }
                // What papers with a like title there are is the first to go when the answer is long.
                for at in (0..items.len()).rev() {
                    if js::length(&json!(items).to_string()) <= TOLD {
                        break;
                    }
                    if let Some(fields) = items[at].as_object_mut() {
                        fields.shift_remove("closest");
                    }
                }
                Ok(json!({ "items": items }))
            }
            _ => Err("research_papers takes action \"search\" or \"check\".".to_owned()),
        }
    }

    /// Whether a reference that is no arXiv identifier exists, and what it is.
    async fn checked_reference(&self, reference: &str) -> Value {
        let told = |error: CoreError| error.message;
        if let Some(doi) = doi_in(reference) {
            return match self.registered(doi).await {
                // Neither of the two registries whose records are read has it, but there are others.
                Ok(None) => match resolves(doi).await {
                    Ok(true) => json!({
                        "reference": reference, "exists": true,
                        "paper": { "doi": doi, "url": format!("https://doi.org/{doi}") },
                        "reason": "Registered with an agency whose records are not read here. Open its link to see what it is.",
                    }),
                    Ok(false) => told_of(reference, Ok(None)),
                    Err(error) => told_of(reference, Err(told(error))),
                },
                other => told_of(reference, other.map_err(told)),
            };
        }
        // Preprints have no DOI at Crossref: arXiv knows them by their title.
        let quoted = format!("ti:\"{}\"", reference.replace('"', " "));
        let mut others = Vec::new();
        for (query, source) in [(reference, "crossref"), (&quoted, "arxiv")] {
            match self.papers(query, source, 5, None).await {
                Ok(papers) => {
                    if let Some(found) = papers.iter().find(|paper| goes_by(paper, reference)) {
                        return told_of(reference, Ok(Some(found.clone())));
                    }
                    others.extend(papers.into_iter().take(1));
                }
                Err(error) => return told_of(reference, Err(told(error))),
            }
        }
        // Titles are cited in many forms, and there are other places, so not finding one proves nothing.
        let closest: Vec<Value> = others
            .iter()
            .map(|paper| json!({ "title": paper["title"], "year": paper["year"], "url": paper["url"] }))
            .collect();
        json!({
            "reference": reference, "exists": null, "closest": closest,
            "reason": "No paper goes by this title at Crossref or arXiv, which is no proof that there is none. Check its DOI or arXiv identifier.",
        })
    }

    /// The papers arXiv has under these identifiers. One it could not have is no error: it has no such paper.
    async fn preprints(&self, ids: &[String]) -> Result<Vec<Value>, CoreError> {
        let mut url = service("export.arxiv.org", "/api/query");
        url.query_pairs_mut()
            .append_pair("id_list", &ids.join(","))
            .append_pair("max_results", &ids.len().to_string());
        let Some(feed) = answer(url).await? else {
            return Ok(Vec::new());
        };
        match arxiv_entries(&String::from_utf8_lossy(&feed)) {
            Err(error) if error.status == 400 && ids.len() > 1 => {
                // One of them spoils the answer for all, so each is asked for by itself.
                let mut papers = Vec::new();
                for id in ids {
                    papers.extend(Box::pin(self.preprints(std::slice::from_ref(id))).await?);
                }
                Ok(papers)
            }
            Err(error) if error.status == 400 => Ok(Vec::new()),
            other => other,
        }
    }

    /// The paper with this DOI or arXiv identifier, if there is one: arXiv's own from arXiv, others from Crossref or, when
    /// it has none, from DataCite.
    async fn registered(&self, given: &str) -> Result<Option<Value>, CoreError> {
        if let Some(id) = arxiv_id(given) {
            let papers = self.preprints(std::slice::from_ref(&id)).await?;
            let mut found = papers.into_iter().find(|paper| paper["arxivId"] == id);
            // arXiv's entry has the journal's DOI or none. The one that was asked for is this preprint's own.
            if let (Some(paper), Some(doi)) = (&mut found, doi_in(given)) {
                paper["doi"] = json!(doi);
            }
            return Ok(found);
        }
        let doi = doi_in(given).unwrap_or(given);
        if let Some(found) = answer(doi_url("api.crossref.org", "/works", doi)?).await? {
            let body = read_json(&found)?;
            return Ok(crossref_entries(std::slice::from_ref(&body["message"])).pop());
        }
        let Some(found) = answer(doi_url("api.datacite.org", "/dois", doi)?).await? else {
            return Ok(None);
        };
        Ok(datacite_entry(&read_json(&found)?))
    }

    /// The papers a service finds for these words, best first.
    async fn papers(
        &self,
        query: &str,
        source: &str,
        count: usize,
        since: Option<u64>,
    ) -> Result<Vec<Value>, CoreError> {
        let Some(found) = answer(search_url(query, source, count, since)?).await? else {
            return Ok(Vec::new());
        };
        let mut papers = match source {
            "arxiv" => arxiv_entries(&String::from_utf8_lossy(&found))?,
            "crossref" => {
                let body = read_json(&found)?;
                crossref_entries(
                    body["message"]["items"]
                        .as_array()
                        .map_or(&[], Vec::as_slice),
                )
            }
            _ => other_entries(&read_json(&found)?, source),
        };
        papers.truncate(count);
        Ok(papers)
    }
}

/// Whether a DOI is registered at all, with whichever agency: the DOI system itself says so.
async fn resolves(doi: &str) -> Result<bool, CoreError> {
    let Some(found) = answer(doi_url("doi.org", "/api/handles", doi)?).await? else {
        return Ok(false);
    };
    Ok(read_json(&found)?["responseCode"] == 1)
}

/// What a check says of one reference: that it exists, that it does not, or, with why, that nobody could say.
fn told_of(reference: &str, found: Result<Option<Value>, String>) -> Value {
    match found {
        Ok(Some(mut paper)) => {
            if let Some(fields) = paper.as_object_mut() {
                fields.shift_remove("abstract");
            }
            authors_told(&mut paper, AUTHORS_OF_MANY);
            json!({ "reference": reference, "exists": true, "paper": paper })
        }
        Ok(None) => json!({ "reference": reference, "exists": false }),
        Err(reason) => json!({ "reference": reference, "exists": null, "reason": reason }),
    }
}

/// Papers as the assistant is told them, which with their abstracts fit one answer: what is left after everything else is
/// shared out among the abstracts.
fn told_whole(mut papers: Vec<Value>) -> Vec<Value> {
    let mut abstracts = Vec::new();
    let most = if papers.len() as u64 > USUAL_FOUND {
        AUTHORS_OF_MANY
    } else {
        AUTHORS_TOLD
    };
    for paper in &mut papers {
        authors_told(paper, most);
        let about = paper
            .as_object_mut()
            .and_then(|fields| fields.shift_remove("abstract"));
        abstracts.push(about.and_then(|about| about.as_str().map(str::to_owned)));
    }
    let rest = js::length(&json!(papers).to_string());
    // Quotation marks and the like take a character more as JSON, and so does the field itself.
    let lengths: Vec<usize> = abstracts
        .iter()
        .flatten()
        .map(|about| js::length(&json!(about).to_string()) + 14)
        .collect();
    let mut shared = shares(&lengths, TOLD.saturating_sub(rest)).into_iter();
    for (paper, about) in papers.iter_mut().zip(abstracts) {
        let Some(about) = about else { continue };
        let whole = js::length(&json!(about).to_string()) + 14;
        let share = shared.next().unwrap_or(0);
        if whole <= share {
            paper["abstract"] = json!(about);
        } else if share > 100 {
            // As much shorter as its written form is longer.
            let kept = (share - 16) * js::length(&about) / whole;
            paper["abstract"] = json!(format!("{}…", js::prefix(&about, kept)));
        }
    }
    papers
}

/// A service's answer as JSON.
fn read_json(bytes: &[u8]) -> Result<Value, CoreError> {
    serde_json::from_slice(bytes).map_err(|_| CoreError::new(502, "Invalid literature response."))
}

/// What a service answers, or nothing when it has no such thing. No redirect is followed.
async fn answer(url: url::Url) -> Result<Option<Vec<u8>>, CoreError> {
    let unavailable =
        |_| CoreError::new(502, "Literature service did not answer. Try again later.");
    let client = client_builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(unavailable)?;
    let mut reply = fetch(&client, url).await?;
    if reply.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(None);
    }
    if !reply.status().is_success() {
        return Err(CoreError::new(
            502,
            format!("Literature service returned {}.", reply.status()),
        ));
    }
    let mut data = Vec::new();
    while let Some(chunk) = reply.chunk().await.map_err(unavailable)? {
        if data.len() + chunk.len() > LARGEST_ANSWER {
            return Err(CoreError::new(413, "literature response too large."));
        }
        data.extend_from_slice(&chunk);
    }
    Ok(Some(data))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_doi_in_chinese_text_ends_where_the_text_goes_on() {
        for given in [
            "（10.1234/real）",
            "「10.1234/real」",
            "10.1234/real；",
            "10.1234/real、",
            "見 https://doi.org/10.1234/real）。",
        ] {
            assert_eq!(doi_in(given), Some("10.1234/real"), "{given}");
        }
    }

    #[test]
    fn throttling_is_bounded_and_does_not_shorten_server_waits() {
        assert_eq!(backoff(429, Some("7"), 0).unwrap().as_secs(), 7);
        assert_eq!(backoff(503, None, 2).unwrap().as_secs(), 8);
        assert!(backoff(429, None, 4).is_none());
        assert!(backoff(429, Some("120"), 0).is_none());
        assert!(backoff(404, None, 0).is_none());
        assert!(backoff(200, None, 0).is_none());
    }

    #[tokio::test]
    async fn a_rate_limit_followed_by_a_success_reuses_the_query() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/works?rows=10", server.local_addr().unwrap());
        let serving = tokio::spawn(async move {
            for status in ["429 Too Many Requests", "200 OK"] {
                let (mut socket, _) = server.accept().await.unwrap();
                let mut request = vec![0; 2048];
                let n = socket.read(&mut request).await.unwrap();
                assert!(request[..n].starts_with(b"GET /works?rows=10 "));
                socket.write_all(format!("HTTP/1.1 {status}\r\nRetry-After: 1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes()).await.unwrap();
            }
        });
        let client = client_builder().no_proxy().build().unwrap();
        let response = fetch(&client, url.parse().unwrap()).await.unwrap();
        assert!(response.status().is_success());
        serving.await.unwrap();
    }

    #[test]
    fn identifiers_and_titles_cannot_redirect_the_lookup() {
        let works = |doi: &str| doi_url("api.crossref.org", "/works", doi);
        assert!(works("https://localhost").is_err());
        assert!(works("10.1234 a/b").is_err());
        let url = works("10.1234/a?x#z").unwrap();
        assert_eq!(url.host_str(), Some("api.crossref.org"));
        assert_eq!(url.query(), None);
        assert!(url.fragment().is_none());
        for (source, host) in [
            ("crossref", "api.crossref.org"),
            ("openalex", "api.openalex.org"),
            ("semantic", "api.semanticscholar.org"),
            ("arxiv", "export.arxiv.org"),
        ] {
            let query = "https://invalid.invalid/?x&rows=100";
            let url = search_url(query, source, 5, None).unwrap();
            assert_eq!(url.host_str(), Some(host));
            assert_eq!(url.query_pairs().count(), 3, "{url}");
            // The service is asked for the years, or its best few may all be older.
            let recent = search_url(query, source, 5, Some(2025)).unwrap();
            assert_ne!(url, recent);
            assert!(recent.as_str().contains("2025"), "{recent}");
        }
        assert!(search_url("x", "file", 5, None).is_err());
        assert!(search_url(" ", "arxiv", 5, None).is_err());
    }

    #[test]
    fn an_identifier_is_read_however_it_is_written() {
        for (given, id) in [
            ("2211.00593", "2211.00593"),
            ("arXiv:2211.00593v3", "2211.00593"),
            ("https://arxiv.org/pdf/2211.00593v1.pdf", "2211.00593"),
            ("10.48550/arXiv.2211.00593", "2211.00593"),
            ("https://doi.org/10.48550/arXiv.2211.00593", "2211.00593"),
            ("cond-mat/0207270v1", "cond-mat/0207270"),
            ("arXiv: 2211.00593", "2211.00593"),
            ("arXiv preprint arXiv:2211.00593", "2211.00593"),
            ("arXiv:2211.00593 [cs.LG]", "2211.00593"),
            ("arxiv.org/abs/2211.00593", "2211.00593"),
            ("https://arxiv.org/html/2211.00593v2/", "2211.00593"),
            ("http://arxiv.org/pdf/2211.00593.", "2211.00593"),
            ("K. Wang et al., 2022. arXiv 2211.00593.", "2211.00593"),
        ] {
            assert_eq!(arxiv_id(given).as_deref(), Some(id), "{given}");
        }
        for not in [
            "10.1234/a",
            "Attention Is All You Need",
            "2211.005",
            "",
            "An arXiv study of 2024.12 papers",
        ] {
            assert_eq!(arxiv_id(not), None, "{not}");
        }
        for (given, doi) in [
            ("10.1234/real", "10.1234/real"),
            ("doi: 10.1234/real", "10.1234/real"),
            ("DOI:10.1234/real.", "10.1234/real"),
            ("http://dx.doi.org/10.1234/real", "10.1234/real"),
            (
                "Lin (2020), https://www.doi.org/10.1234/real).",
                "10.1234/real",
            ),
            (
                "10.1016/S0140-6736(05)67920-8",
                "10.1016/S0140-6736(05)67920-8",
            ),
            ("(10.1016/S0140-6736(05))", "10.1016/S0140-6736(05)"),
        ] {
            assert_eq!(doi_in(given), Some(doi), "{given}");
        }
        assert_eq!(doi_in("Version 10.1 of it"), None);
    }

    #[test]
    fn only_tags_are_taken_out_of_a_text() {
        for (text, expected) in [
            (
                "We reach errors of <1% for models with >99% accuracy.",
                "We reach errors of <1% for models with >99% accuracy.",
            ),
            (
                "Models of <1B parameters beat those of >10B",
                "Models of <1B parameters beat those of >10B",
            ),
            ("if a<b and c>d", "if a<b and c>d"),
            (
                "<jats:p>One <i>two</i></jats:p><p class=\"x\">three</p>",
                "One two three",
            ),
            (
                "H<sub>2</sub>O &amp; <mml:math><mml:mi>x</mml:mi></mml:math>",
                "H 2 O & x",
            ),
        ] {
            assert_eq!(plain(text), expected);
        }
    }

    #[test]
    fn a_paper_goes_by_its_title_or_by_what_stands_before_the_colon() {
        let paper = json!({ "title": "Interpretability in the Wild: a Circuit for Indirect Object Identification" });
        for title in [
            "Interpretability in the wild",
            "Interpretability in the Wild: A circuit for indirect object identification.",
        ] {
            assert!(goes_by(&paper, title), "{title}");
        }
        assert!(!goes_by(&paper, "Interpretability"));
        assert!(!goes_by(&json!({ "title": "Vision: a survey" }), "Vision"));
        let [work] = &crossref_entries(&[
            json!({ "DOI": "10.1/a", "title": ["Grokking"], "subtitle": ["Generalization beyond overfitting"] }),
        ])[..] else {
            panic!()
        };
        assert_eq!(work["title"], "Grokking: Generalization beyond overfitting");
    }

    #[test]
    fn twenty_papers_with_hundreds_of_authors_fit_one_answer() {
        let papers: Vec<Value> = (0..20)
            .map(|at| json!({ "title": format!("Paper {at} ").repeat(8), "authors": vec!["A. Person"; 500].join(" and "), "doi": "10.48550/arXiv.2211.00593", "url": "https://arxiv.org/abs/2211.00593", "abstract": "\"Words\" in it. ".repeat(200) }))
            .collect();
        let told = told_whole(papers);
        assert!(js::length(&json!(told).to_string()) <= TOLD);
        assert_eq!(told.len(), 20);
        assert!(text(&told[0], "authors").ends_with(" and 497 others"));
        assert!(text(&told[19], "abstract").ends_with('…'));
    }

    #[test]
    fn words_are_all_looked_for_and_a_query_with_fields_goes_as_it_is() {
        assert_eq!(
            arxiv_query("indirect object \"activation patching\"", None),
            "all:indirect AND all:object AND all:\"activation patching\""
        );
        assert_eq!(
            arxiv_query("ti:grokking AND cat:cs.LG", None),
            "ti:grokking AND cat:cs.LG"
        );
        for (query, asked) in [
            (
                "sparse autoencoder AND steering",
                "all:sparse AND all:autoencoder AND all:steering",
            ),
            (
                "\"activation patching\" OR \"causal tracing\"",
                "all:\"activation patching\" OR all:\"causal tracing\"",
            ),
            (
                "(probing OR steering) refusal NOT vision",
                "(all:probing OR all:steering) AND all:refusal ANDNOT all:vision",
            ),
            // What makes no sense is read as words.
            ("AND probing (steering", "all:probing AND all:steering"),
        ] {
            assert_eq!(arxiv_query(query, None), asked, "{query}");
        }
        assert_eq!(
            arxiv_query("probing", Some(2025)),
            "(all:probing) AND submittedDate:[202501010000 TO 999912312359]"
        );
    }

    #[test]
    fn every_services_answer_reads_the_same() {
        let crossref = crossref_entries(&[
            json!({"DOI":"10.1234/a","title":["A <i>small</i> study"],"author":[{"family":"Lin","given":"A"},{"name":"A Lab"}],"published":{"date-parts":[[2025]]},"container-title":["J"],"abstract":"<jats:p>We &amp; they.</jats:p>","is-referenced-by-count":7,"URL":"ignored"}),
            json!({}),
        ]);
        assert_eq!(
            crossref,
            [
                json!({ "title": "A small study", "doi": "10.1234/a", "authors": "A Lin and A Lab", "year": "2025", "venue": "J", "url": "https://doi.org/10.1234/a", "abstract": "We & they.", "citedBy": 7 })
            ]
        );
        let alex = other_entries(
            &json!({"results":[{"title":"Study","doi":"https://doi.org/10.48550/arxiv.2211.00593","publication_year":2022,"authorships":[{"author":{"display_name":"K Wang"}}],"abstract_inverted_index":{"circuit":[2],"We":[0],"find":[1,3]}}]}),
            "openalex",
        );
        assert_eq!(alex[0]["arxivId"], "2211.00593");
        assert_eq!(alex[0]["abstract"], "We find circuit find");
        let semantic = other_entries(
            &json!({"data":[{"title":"Short","authors":[{"name":"Li"}],"externalIds":{"ArXiv":"2301.05217"}},{"title":" "}]}),
            "semantic",
        );
        assert_eq!(
            semantic,
            [
                json!({ "title": "Short", "doi": "", "authors": "Li", "year": "", "venue": "", "arxivId": "2301.05217", "url": "https://arxiv.org/abs/2301.05217" })
            ]
        );
        let datacite = datacite_entry(&json!({"data":{"attributes":{"doi":"10.5281/zenodo.1","titles":[{"title":"Data"}],"creators":[{"name":"Li"}],"publicationYear":2024,"publisher":"Zenodo"}}})).unwrap();
        assert_eq!(
            (&datacite["venue"], &datacite["year"]),
            (&json!("Zenodo"), &json!("2024"))
        );
    }

    #[test]
    fn arxivs_feed_is_read_as_text_and_its_errors_as_errors() {
        let feed = r#"<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>ArXiv Query</title>
<entry><id>http://arxiv.org/abs/2211.00593v1</id><published>2022-11-01T00:00:00Z</published><title>Interpretability in
  the Wild: a Circuit &amp; more</title><summary>  We <b>explain</b> &#8220;IOI&#8221;. </summary>
<author><name>Kevin Wang</name></author><author><name>Alexandre Variengien</name></author>
<arxiv:doi xmlns:arxiv="http://arxiv.org/schemas/atom">10.1000/x</arxiv:doi></entry></feed>"#;
        let signs = "<feed><entry><id>http://arxiv.org/abs/2211.00593v1</id><title>Models of &lt;1B beat &gt;10B</title><summary>From &lt;50% to 3%, while &gt;95%.</summary></entry></feed>";
        let [signs] = &arxiv_entries(signs).unwrap()[..] else {
            panic!()
        };
        assert_eq!(
            (text(signs, "title"), text(signs, "abstract")),
            ("Models of <1B beat >10B", "From <50% to 3%, while >95%.")
        );
        // Too many requests, say, is no list of papers without this one.
        assert_eq!(arxiv_entries("Rate exceeded.").unwrap_err().status, 502);
        assert_eq!(
            arxiv_entries(feed).unwrap(),
            [
                json!({ "title": "Interpretability in the Wild: a Circuit & more", "doi": "10.1000/x", "authors": "Kevin Wang and Alexandre Variengien", "year": "2022", "venue": "arXiv 2211.00593", "arxivId": "2211.00593", "url": "https://arxiv.org/abs/2211.00593", "abstract": "We explain “IOI”." })
            ]
        );
        let error = "<feed><entry><id>http://arxiv.org/api/errors#x</id><title>Error</title><summary>incorrect id format</summary></entry></feed>";
        assert!(
            arxiv_entries(error)
                .unwrap_err()
                .message
                .contains("incorrect id format")
        );
        assert!(arxiv_entries("<!DOCTYPE x><feed/>").is_err());
        assert_eq!(arxiv_entries("<feed></feed>").unwrap(), Vec::<Value>::new());
    }
}
