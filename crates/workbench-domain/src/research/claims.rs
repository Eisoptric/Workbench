//! The figures a text states, and which of them a project's records hold. It reads numbers and not what is said about
//! them: a figure that is found may still be said of the wrong thing, and one that is not may come from a paper, or be the
//! writer's own sum. `workbench-core/src/research/claims.rs` gathers the records.
use std::collections::{HashMap, HashSet};
use std::sync::LazyLock;

use regex::{Captures, Regex};
use serde_json::{Value, json};

use super::score_number;
use crate::js;

/// The most figures of one text that are looked for.
pub const MOST_FIGURES: usize = 300;
/// How many characters around a figure are shown with it.
const CONTEXT_BEFORE: usize = 40;
const CONTEXT_AFTER: usize = 40;
/// The most numbers taken from one file or log.
pub const MOST_NUMBERS: usize = 5_000;
/// A longer list of numbers in a file is read after what stands beside it: the weights of a layer, before a result.
const LONG_LIST: usize = 64;
/// Stands where a character of a line was blanked out: white space, but no space that anyone wrote.
const BLANK: char = '\u{c}';

fn pattern(text: &str) -> Regex {
    Regex::new(text).expect("this pattern is valid")
}

/// A number as people write one: `0.873`, `1,204`, `.87`, `1.2e-3`.
const WRITTEN: &str =
    r"(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+\-−]?\d+)?|\.\d+(?:[eE][+\-−]?\d+)?";
static NUMBER: LazyLock<Regex> = LazyLock::new(|| pattern(WRITTEN));
/// What holds digits that are no figure: addresses, identifiers, dates, times and versions with several dots.
static NOT_FIGURES: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r#"(?x)
        https?://[^\s<>"'`\p{Han}，。；：、（）「」『』《》【】！？]+
        | \]\([^)\s]*\)
        | \b10\.\d{4,9}/[^\s\p{Han}，。；、（）「」]+
        | \b\d{4}\.\d{4,5}(?:v\d+)?\b
        | \b[A-Za-z]+_[0-9a-f]{8,}\b
        | \b\d{4}-\d{1,2}-\d{1,2}\b
        | \b\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\b
        | \d+(?:\.\d+){2,}"#,
    )
});
/// Code in a line, which is not prose unless a number is all it is.
static INLINE_CODE: LazyLock<Regex> = LazyLock::new(|| pattern(r"`+([^`\n]+)`+"));

/// A tag of HTML, as in a table or a line break.
static TAG: LazyLock<Regex> = LazyLock::new(|| pattern(r"</?[A-Za-z][^<>\n]{0,200}>"));
/// Marks in a line that say nothing by themselves, or stand for another: what each is read as is in `readable`.
static MARKS: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?x)
        (?P<space>[\u{a0}\u{2000}-\u{200a}\u{202f}\u{205f}\u{3000}] | &(?:nbsp|ensp|emsp|thinsp);)
        | (?P<nothing>[\u{200b}\u{feff}] | \*+ | `+ | _\{ | \\[()\[\],;:!]
            | \\(?:mathbf|boldsymbol|mathrm|mathit|textbf|textit|text|emph|underline|bm|bf)\b\s*\{? | [{}])
        | (?P<about><?[-=]{1,3}> | [～〜∼] | &[rR]arr; | &(?:plusmn|pm);
            | \\(?:pm|mp|sim|approx|to|rightarrow|Rightarrow|longrightarrow|leadsto)\b)
        | (?P<below>&(?:lt|le);) | (?P<above>&(?:gt|ge);)
        | (?P<percent>\\%) | (?P<times>\\(?:times|cdot)\b | &times;)",
    )
});
/// The marks of a quoted line.
static QUOTED: LazyLock<Regex> = LazyLock::new(|| pattern(r"^\s*(?:>\s?)+"));
/// A number set as mathematics: `$0.99$`. A price has no second sign, or a space before it.
static MATHS: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r"\$([\d.,+\-−=~±<>%×/()\[\]\x0c](?:[\d.,\s+\-−=~±<>%×/()\[\]–—^]*[\d.,%)\]\x0c])?)\$")
});

/// A word before a number that makes it the version of a program or a licence.
static VERSION: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?ix)(?:^|[^\p{Latin}])
        (?:versions?|ver\.?|v|python|pytorch|torch|tensorflow|jax|keras|cuda|cudnn|rocm|transformers|numpy|scipy|pandas|vllm|triton
        |node(?:\.js)?|rust|java|julia|go|gcc|clang|glibc|cmake|docker|slurm|ubuntu|debian|linux|macos|windows|ios|android
        |apache|a?l?gpl|mit|bsd|cc[\s-]by(?:-(?:sa|nc|nd))*|http|tls|ssl|unicode|版本)\s*[(\[]*$",
    )
});
/// A word before a number that makes it a name's: a section, a table, or a model. A share is none of these.
static NAMED: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?ix)(?:^|[^\p{Latin}])
        (?:sections?|sec\.?|§+|tables?|tab\.?|figures?|fig\.?|eqs?\.?|equations?|chapters?|appendix|steps?|phases?|stages?
        |gpt|claude|gemini|llama|qwen|mistral|gemma|phi|opus|sonnet|haiku|fable|deepseek|olmo|pythia|grok|kimi|glm|falcon|yi
        |表|圖|图|節|节|章|第|式|版)\s*[(\[]*$",
    )
});
/// A word after a number that makes it a section's.
static NAMED_AFTER: LazyLock<Regex> = LazyLock::new(|| pattern(r"^\s*(?:小?[節节]|章|版)"));
/// A word before a number that makes it a setting: it is worth a mention only when the records have it. 前 is "the first so
/// many" only where no other character stands before it: in 微調前 it says when.
static SETTING: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?ix)(?:(?:^|[^\p{Latin}])
        (?:temperature|temp|top[\ _-]?[pk]|lr|learning[\ _-]rates?|weight[\ _-]decay|dropout|alpha|beta|gamma|epsilon|sigma|lambda
        |momentum|seeds?|thresholds?|batch(?:[\ _-]size)?|warm-?up|ratio|quantiles?|top|chance(?:\ level)?|random
        |α|β|γ|ε|σ|λ|溫度|學習率|門檻|閾值|種子|隨機|温度|学习率|阈值|种子|随机)|(?:^|[^\p{Han}])前)
        \s*(?:of|is|was|at|to|=|:|：|＝|為|是|設為|为|设为)?\s*[(\[]*$",
    )
});
/// What stands after a percentage that says how sure an interval is, not what was measured.
static CONFIDENCE: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?ix)^\s*-?\s*(?:
        (?:(?:bootstrap(?:ped)?|percentile|paired|clustered|t|z|wilson|normal|exact|bca|basic|studentized|bayesian|two-sided|one-sided
            |highest|posterior|density)[\s-]+){0,4}(?:CIs?\b|HDIs?\b|confidence|credible|levels?\b|intervals?\b)
        |percentiles?\b|quantiles?\b|的?(?:信賴|置信|信心|信赖|區間|区间|分位))",
    )
});
/// Points of a percentage.
static POINTS: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r"(?i)^\s*(?:pp\b|p\.p\.|(?:percentage[\s-]+)?points?\b|[個个]?百分[點点])")
});
/// So many times as large.
static TIMES: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"(?i)^(?:x(?:$|[^\p{Latin}])|\s*×|-?\s?fold\b|\s*倍)"));
/// The same in a word, which for a whole number is how often something was done.
static TIMES_WORD: LazyLock<Regex> = LazyLock::new(|| pattern(r"(?i)^\s+times\b"));
/// A unit of time, size or money, whose figures are not a run's results.
static UNIT: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?ix)^\s*
        (?:(?:s|secs?|seconds?|ms|mins?|minutes?|h|hrs?|hours?|days?|weeks?|gib|gb|mib|mb|kib|kb|tb|tokens?|tok/s|it/s|w|watts?|kwh|usd
        |dollars?|epochs?|steps?|layers?|heads?|params?|parameters?|years?|months?|[cgt]pu[\s-]*(?:hours?|days?|h)
        |thousand|million|billion|trillion|[kmbt]n?)\b
        |°|[個个]?(?:秒|分鐘|分钟|小時|小时|天|週|周|星期|月|年)|步|層|层|頭|头|元|美元|美金|千|萬|万|億|亿|兆)",
    )
});
/// What is counted, when a whole number is a count of samples.
static COUNTED: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?ix)^\s*(?:[a-z-]+\s+)?
        (?:(?:samples?|examples?|items?|questions?|problems?|prompts?|pairs?|cases?|sentences?|instances?)\b
        |[個个]?(?:樣本|样本|例子|題目|题目|問題|问题|句子)|道?[題题]|[筆笔對对條条份]+)",
    )
});
/// The words for a count that come before it.
static COUNT_OF: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"(?i)(?:^|[^\p{Latin}])n\s*[=＝]\s*$"));
/// The rest of "1.2 × 10⁻³", "1.2 x 10^-3" and "1.2 \times 10^{-3}", as it is read.
static POWER: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r"(?x)^\s*(?:[×x·]\s*)?10\s*
        (?:\^[\s(]*(?P<plain>[+\-−]?\d{1,3}) | (?P<raised>[⁺⁻]?[⁰¹²³⁴⁵⁶⁷⁸⁹]{1,3}))",
    )
});
/// The rest of "93 of 120" and "93/120".
static OUT_OF: LazyLock<Regex> = LazyLock::new(|| {
    pattern(r"(?i)^(?:\s*/\s*|\s+(?:out\s+)?of\s+(?:the\s+)?)(\d{1,3}(?:,\d{3})+|\d+)(?:$|[^\d./])")
});
/// A line that opens a section, or an item, with its number.
static NUMBERED: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"^\s*(?:#+\s*\d|[1-9]\d?\.\d{1,2}\.?\s+[\p{Lu}\p{Han}])"));
/// Two numbers of which only the second has its unit: "64.7–77.3%", "from 71.0 to 94.5%".
static RANGE: LazyLock<Regex> = LazyLock::new(|| {
    pattern(&format!(
        r"(?ix)({WRITTEN})\s*(–|—|-|~|\bto\b|\band\b|\bthrough\b|至|到|→|和|與)\s*[+\-−]?({WRITTEN})\s*
        (?:([%％])|((?:percentage[\s-]+)?points?\b|pp\b|[個个]?百分[點点]))"
    ))
});
/// An interval that follows a share: "71.0% (64.7–77.3)", "6.5 points, 95% CI [1.2, 11.8]".
static INTERVAL: LazyLock<Regex> = LazyLock::new(|| {
    pattern(&format!(
        r"(?ix)^\s*[,;，；]?\s*[(\[（]?\s*(?:9\d(?:\.\d+)?\s*[%％]\s*)?
        (?:(?:[a-z-]+\s+){{0,3}}(?:CIs?|intervals?)\b|的?(?:信賴|置信|信心|信赖)?[區区][間间])?\s*(?:of|is|was|=|:|：|為|是|为)?\s*
        [(\[（]?\s*[+\-−]?({WRITTEN})\s*(?:–|—|-|~|\bto\b|,|，|;|至|到|、)\s*[+\-−]?({WRITTEN})\s*[)\]）]"
    ))
});
/// A run, a version or an experiment by its identifier, or by enough of its start to tell it.
static RECORD: LazyLock<Regex> =
    LazyLock::new(|| pattern(r"\b(?:run|version|experiment)_[0-9a-f]{6,16}\b"));
/// How long an identifier is after its kind.
const IDENTIFIER: usize = 16;

/// How a figure is written, which decides what it can stand for.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum Kind {
    Decimal,
    Percent,
    /// A difference between two shares.
    Points,
    /// How many samples.
    Count,
    /// So many of so many.
    Share,
    /// How many times as large as something else.
    Times,
}

/// One figure of a text.
#[derive(Clone, Debug, PartialEq)]
pub struct Figure {
    /// As it is written.
    pub text: String,
    /// The words around it.
    pub context: String,
    pub kind: Kind,
    /// Its size, without a sign: 87.3 for "−87.3%". The words around it often carry the sign.
    pub value: f64,
    /// For a share, of how many.
    pub of: f64,
    /// Half a unit of its last digit: how far from it a value can lie that was rounded to it.
    pub slack: f64,
    /// Whether it says what came out. A setting, or a ratio, is mentioned only when the records have it.
    pub result: bool,
}

/// The runs, versions and experiments a text names, each once, in order. One may be cut short.
pub fn records_named(text: &str) -> Vec<&str> {
    let mut named: Vec<&str> = Vec::new();
    for found in RECORD.find_iter(text) {
        if !named.contains(&found.as_str()) {
            named.push(found.as_str());
        }
    }
    named
}

/// Whether a name in a text is a whole identifier, which either is there or is not. A shorter one may be another word.
pub fn is_whole_identifier(name: &str) -> bool {
    name.split_once('_')
        .is_some_and(|(_, id)| id.len() == IDENTIFIER)
}

/// The lines of a text that are prose, tables or lists: not the code between fences.
fn prose(text: &str) -> impl Iterator<Item = &str> {
    let mut fence: Option<&str> = None;
    text.lines().filter(move |line| {
        let start = line.trim_start();
        let mark = ["```", "~~~"]
            .into_iter()
            .find(|mark| start.starts_with(mark));
        match (fence, mark) {
            (None, Some(mark)) => {
                fence = Some(mark);
                false
            }
            (Some(open), Some(mark)) if open == mark => {
                fence = None;
                false
            }
            (open, _) => open.is_none(),
        }
    })
}

/// `with`, and blanks up to `bytes`, so that everything after it stays where it is.
fn padded(with: &str, bytes: usize) -> String {
    let mut made = with.to_owned();
    made.extend(std::iter::repeat_n(BLANK, bytes.saturating_sub(with.len())));
    made
}

/// A line as its figures are read in it: as long as the line, byte for byte, without the marks of Markdown, HTML and LaTeX,
/// and with every arrow and every kind of space as one that is known here.
fn readable(line: &str) -> String {
    let line = QUOTED.replace(line, |found: &Captures| padded("", found[0].len()));
    let line = TAG.replace_all(&line, |found: &Captures| {
        let raised = found[0].to_ascii_lowercase().starts_with("<sup");
        padded(if raised { "^" } else { " " }, found[0].len())
    });
    let line = MARKS.replace_all(&line, |found: &Captures| {
        let read_as = [
            ("space", " "),
            ("about", "~"),
            ("below", "<"),
            ("above", ">"),
            // As long as `\\%`, with its sign where the text ends.
            ("percent", "\u{c}%"),
            ("times", "×"),
        ]
        .into_iter()
        .find(|(name, _)| found.name(name).is_some())
        .map_or("", |(_, read_as)| read_as);
        padded(read_as, found[0].len())
    });
    let mut line = line.into_owned();
    let maths: Vec<(usize, usize)> = MATHS
        .find_iter(&line)
        .map(|found| (found.start(), found.end()))
        .collect();
    for (start, end) in maths {
        // "$5 and then 6$" would be two prices.
        if line[end..].starts_with(|next: char| next.is_ascii_digit()) {
            continue;
        }
        line.replace_range(start..=start, &padded("", 1));
        line.replace_range(end - 1..end, &padded("", 1));
    }
    line
}

/// The parts of a line whose digits are no figures.
fn passed_over(line: &str) -> Vec<(usize, usize)> {
    let mut parts: Vec<(usize, usize)> = NOT_FIGURES
        .find_iter(line)
        .chain(TAG.find_iter(line))
        .map(|found| (found.start(), found.end()))
        .collect();
    for code in INLINE_CODE.captures_iter(line) {
        let content = &code[1];
        // `0.71 → 0.78` is a figure in the look of code; `--lr 0.01` is not one.
        let words = NUMBER.replace_all(content, "");
        if words.chars().any(char::is_alphabetic) {
            let whole = code.get(0).expect("a match has itself");
            parts.push((whole.start(), whole.end()));
        }
    }
    parts
}

/// The words around a part of a line, as they are shown with it: whole words, without the marks of formatting.
fn context(line: &str, start: usize, end: usize) -> String {
    let (before, after) = (&line[..start], &line[end..]);
    let mut from = start - js::suffix(before, CONTEXT_BEFORE).len();
    if from > 0 {
        // Not from the middle of a word.
        from += line[from..start].find(char::is_whitespace).unwrap_or(0);
    }
    let kept = js::prefix(after, CONTEXT_AFTER).len();
    let mut to = end + kept;
    if to < line.len() {
        to = end + line[end..to].rfind(char::is_whitespace).unwrap_or(kept);
    }
    let words = TAG
        .replace_all(&line[from..to], " ")
        .replace(['*', '`'], "")
        .replace('|', " · ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let words = words.trim_matches(|character: char| {
        character.is_whitespace() || matches!(character, '·' | '#' | '>' | '-')
    });
    format!(
        "{}{words}{}",
        if from > 0 { "…" } else { "" },
        if to < line.len() { "…" } else { "" }
    )
}

/// The value a number is written as, and half a unit of its last digit.
fn read(number: &str) -> Option<(f64, f64)> {
    let plain = number.replace(',', "").replace('−', "-");
    let value: f64 = plain.parse().ok()?;
    let (digits, exponent) = plain
        .split_once(['e', 'E'])
        .map_or((plain.as_str(), 0), |(digits, exponent)| {
            (digits, exponent.parse().unwrap_or(0))
        });
    let decimals = digits.split_once('.').map_or(0, |(_, after)| after.len());
    let last = exponent - i32::try_from(decimals).ok()?;
    value.is_finite().then(|| (value, 0.5 * 10_f64.powi(last)))
}

/// The power of ten that a number is multiplied by, when one follows it, and how long that is.
fn power_of_ten(after: &str) -> Option<(f64, usize)> {
    let found = POWER.captures(after)?;
    let digits: String = found
        .name("plain")
        .or_else(|| found.name("raised"))?
        .as_str()
        .chars()
        .map(|character| match character {
            '⁻' | '−' => '-',
            '⁺' => '+',
            '¹' => '1',
            '²' => '2',
            '³' => '3',
            '⁰' => '0',
            '⁴'..='⁹' => char::from(b'4' + (character as u32 - '⁴' as u32) as u8),
            other => other,
        })
        .collect();
    let power: i32 = digits.parse().ok()?;
    Some((10_f64.powi(power), found[0].len()))
}

/// Whether an amount of time, size or money follows. "0.65 w/o tuning" is no power.
fn is_amount(after: &str) -> bool {
    UNIT.find(after).is_some_and(|unit| {
        !(unit.as_str().trim().eq_ignore_ascii_case("w") && after[unit.end()..].starts_with('/'))
    })
}

/// A line of a text, as it is written and as it is read.
struct Line<'a> {
    written: &'a str,
    read: &'a str,
}

impl Line<'_> {
    /// What the number at `start` to `end` is, when it is a figure, with where its text ends. `unit` is the one that a
    /// number beside it has for both.
    fn figure_at(&self, start: usize, end: usize, unit: Option<Kind>) -> Option<(Figure, usize)> {
        let before = &self.read[..start];
        let number = &self.read[start..end];
        let (value, slack) = read(number)?;
        let whole = !number.contains(['.', 'e', 'E']);
        let (value, slack, whole, end) = match power_of_ten(&self.read[end..]) {
            Some((by, length)) => {
                let mut end = end + length;
                // With the bracket or brace that closes it.
                if self.written[end..].starts_with(['}', ')']) {
                    end += 1;
                }
                (value * by, slack * by, false, end)
            }
            None => (value, slack, whole, end),
        };
        let after = &self.read[end..];

        let mut left = before.chars().rev();
        let (last, second) = (left.next(), left.next());
        let latin = |character: Option<char>| {
            character.is_some_and(|character| character.is_ascii_alphabetic() || character == '_')
        };
        let digit = |character: Option<char>| character.is_some_and(|c| c.is_ascii_digit());
        // Part of a word, a name, a path or a longer number.
        if latin(last)
            || digit(last)
            || matches!(last, Some('#' | '@' | '$' | '€' | '£' | '¥' | '￥'))
        {
            return None;
        }
        let joined = match last {
            Some('-' | '/') => latin(second),
            Some('.' | '^') => latin(second) || digit(second),
            // "qwen:7" is a name, and "accuracy:0.71" is not.
            Some(':') => digit(second) || (latin(second) && value >= 1.0),
            _ => false,
        };
        if joined {
            return None;
        }
        let lead = before.trim_end_matches([' ', BLANK, '~', '≈', '+', '-', '−', '±', '(', '[']);
        // A bound says no value, and a price is no result.
        if lead.ends_with(['<', '>', '≤', '≥', '$', '€', '£', '¥', '￥'])
            || ["==", ">=", "<=", "~=", "!="]
                .iter()
                .any(|mark| lead.ends_with(mark))
        {
            return None;
        }
        let rest = after.trim_start_matches([' ', BLANK]);
        let gap = after.len() - rest.len();
        let spaces = after[..gap].matches(' ').count();
        let sign = rest
            .chars()
            .next()
            .filter(|sign| matches!(sign, '%' | '％') && spaces <= 1);
        // A share is no version, no section and no model's name, and neither is a number below one a section or a model.
        let is_share = sign.is_some() || unit.is_some() || POINTS.is_match(after);
        if !is_share
            && (VERSION.is_match(before)
                || NAMED_AFTER.is_match(after)
                || (NAMED.is_match(before) && value >= 1.0))
        {
            return None;
        }
        // Nothing, or all, is said of much besides results.
        let mut result = !SETTING.is_match(before) && value != 0.0;

        let made = |kind: Kind, end: usize, of: f64, result: bool| {
            let sign = match last {
                Some(sign @ ('-' | '−' | '+')) if !digit(second) && second != Some('%') => {
                    sign.len_utf8()
                }
                _ => 0,
            };
            let written = self.written[start - sign..end]
                .replace("\\times", "×")
                .replace("\\cdot", "·")
                .replace(['*', '`', '\\', '$'], "");
            Some((
                Figure {
                    text: written.split_whitespace().collect::<Vec<_>>().join(" "),
                    context: context(self.written, start - sign, end),
                    kind,
                    value,
                    of,
                    slack,
                    result,
                },
                end,
            ))
        };

        // A share of a hundred, or points of one.
        if let Some(sign) = sign {
            let past = end + gap + sign.len_utf8();
            if CONFIDENCE.is_match(&self.read[past..]) {
                return None;
            }
            return match POINTS.find(&self.read[past..]) {
                Some(points) => made(Kind::Points, past + points.end(), 0.0, result),
                None => made(Kind::Percent, past, 0.0, result && value != 100.0),
            };
        }
        if let Some(points) = POINTS.find(after) {
            return made(Kind::Points, end + points.end(), 0.0, result);
        }
        if let Some(unit) = unit {
            return made(unit, end, 0.0, result);
        }
        if let Some(times) = TIMES
            .find(after)
            .or_else(|| TIMES_WORD.find(after).filter(|_| !whole))
        {
            // "3 × 4" and "3x3" are shapes.
            let shape = after[times.start()..]
                .trim_start_matches([' ', BLANK, 'x', 'X', '×'])
                .starts_with(|next: char| next.is_ascii_digit());
            let past = end
                + times
                    .as_str()
                    .trim_end_matches(|c: char| !"xX×倍ds".contains(c))
                    .len();
            return if shape {
                None
            } else {
                made(Kind::Times, past, 0.0, false)
            };
        }
        if latin(after.chars().next()) || is_amount(after) {
            return None;
        }

        if whole {
            if let Some(of) = OUT_OF.captures(after) {
                let total = of.get(1).expect("the pattern has one group");
                let (count, _) = read(total.as_str())?;
                let past = end + total.end();
                if value > count || count < 2.0 {
                    return None;
                }
                // A date or a split looks the same, so by itself it is mentioned only when the records have it.
                result &= COUNTED.is_match(&self.read[past..]);
                return made(Kind::Share, past, count, result);
            }
            if let Some(counted) = COUNTED.find(after) {
                return made(Kind::Count, end + counted.end(), 0.0, result);
            }
            if COUNT_OF.is_match(before) {
                return made(Kind::Count, end, 0.0, result);
            }
            return None;
        }
        made(Kind::Decimal, end, 0.0, result)
    }
}

/// The numbers of a line whose unit stands only at the second of two, by where each starts.
fn units_shared(line: &str) -> HashMap<usize, Kind> {
    let mut units = HashMap::new();
    for range in RANGE.captures_iter(line) {
        let part = |at: usize| range.get(at).map(|part| (part.start(), part.as_str()));
        let (Some((start, first)), Some((_, joint)), Some((_, second))) =
            (part(1), part(2), part(3))
        else {
            continue;
        };
        let end = range.get(0).map_or(0, |whole| whole.end());
        let kind = if range.get(4).is_some() {
            Kind::Percent
        } else {
            Kind::Points
        };
        let (Some((from, _)), Some((to, _))) = (read(first), read(second)) else {
            continue;
        };
        let decimal = first.contains('.');
        // "in 2024 and 95%" are two things, and so are "0.71 to 95%" and "0.8, 95% CI".
        let one_thing = (from >= 1.0 || to < 1.0)
            && (decimal || (from <= 100.0 && !matches!(joint, "and" | "和" | "與")));
        if one_thing && !(kind == Kind::Percent && CONFIDENCE.is_match(&line[end..])) {
            units.insert(start, kind);
        }
    }
    units
}

/// The figures a text states, each once: numbers with decimals, percentages, differences in points, and counts of samples.
/// Left out are other whole numbers, code, names with digits in them, identifiers, dates, versions, sections, bounds,
/// confidence levels, and amounts of time, size or money.
pub fn figures(text: &str) -> Vec<Figure> {
    stated(text).0
}

/// The same, with the decimals and percentages that were left out, as they are written: one may be a figure after all.
pub fn stated(text: &str) -> (Vec<Figure>, Vec<String>) {
    let mut found: Vec<Figure> = Vec::new();
    let mut passed: Vec<String> = Vec::new();
    let mut known: HashMap<(Kind, String), usize> = HashMap::new();
    for written in prose(text) {
        let read = readable(written);
        let line = Line {
            written,
            read: &read,
        };
        let parts = passed_over(written);
        let numbered = NUMBERED.is_match(&read);
        let mut units = units_shared(&read);
        let mut from = 0;
        for (at, number) in NUMBER.find_iter(&read).enumerate() {
            let (start, end) = (number.start(), number.end());
            let within = |(left, right): &(usize, usize)| start < *right && end > *left;
            if start < from || parts.iter().any(within) {
                continue;
            }
            let Some((figure, past)) = line.figure_at(start, end, units.get(&start).copied())
            else {
                let percent = read[end..].trim_start().starts_with(['%', '％']);
                let part_of_a_word = read[..start]
                    .chars()
                    .next_back()
                    .is_some_and(|last| last.is_alphanumeric() || matches!(last, '_' | '.' | '-'));
                if (percent || number.as_str().contains('.')) && !part_of_a_word {
                    let sign = if percent { "%" } else { "" };
                    let text = format!("{}{sign}", number.as_str());
                    if !passed.contains(&text) {
                        passed.push(text);
                    }
                }
                continue;
            };
            if at == 0 && numbered && figure.kind == Kind::Decimal {
                continue;
            }
            from = past;
            if matches!(figure.kind, Kind::Percent | Kind::Points)
                && let Some(interval) = INTERVAL.captures(&read[past..])
            {
                let ends = [interval.get(1), interval.get(2)];
                let ends: Vec<(usize, f64)> = ends
                    .into_iter()
                    .flatten()
                    .filter_map(|end| Some((past + end.start(), self::read(end.as_str())?.0)))
                    .collect();
                // "71% (0.65–0.77)" says it another way.
                if figure.value < 1.0 || ends.iter().any(|(_, value)| *value >= 1.0) {
                    units.extend(ends.into_iter().map(|(start, _)| (start, figure.kind)));
                }
            }
            match known.get(&(figure.kind, figure.text.clone())) {
                // The same number may be a setting first, and then what came out.
                Some(&before) => {
                    if figure.result && !found[before].result {
                        found[before] = figure;
                    }
                }
                None => {
                    known.insert((figure.kind, figure.text.clone()), found.len());
                    found.push(figure);
                }
            }
        }
    }
    (found, passed)
}

/// What a number of the records is. The first ones say most, so among several that match a figure theirs is told.
#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum Is {
    /// The mean of a score over a run's samples.
    Mean,
    /// The average of an experiment's runs' means, one for each seed, say, and how far they lie from it.
    Average,
    /// The planned estimate of a run, or an end of its interval, as recomputed from the sealed samples.
    Estimate,
    /// A comparison of two runs, sample by sample.
    Paired,
    /// How many samples, or errors, or samples of a score's.
    Count,
    /// The difference between two runs' means, what share of the first that is, and how many times it.
    Difference,
    Change,
    Ratio,
    /// A training metric at its first, last, lowest or highest.
    Metric,
    /// A number in a file a run wrote, or in an analysis kept with it.
    Output,
    /// What the version was given.
    Setting,
    /// Printed by the program.
    Log,
}

impl Is {
    fn name(self) -> &'static str {
        match self {
            Self::Mean => "mean",
            Self::Average => "average",
            Self::Estimate => "estimate",
            Self::Paired => "paired",
            Self::Count => "count",
            Self::Difference => "difference",
            Self::Change => "change",
            Self::Ratio => "ratio",
            Self::Metric => "metric",
            Self::Output => "output",
            Self::Setting => "setting",
            Self::Log => "log",
        }
    }
}

/// A number the records hold.
#[derive(Clone, Debug, PartialEq)]
pub struct Fact {
    pub is: Is,
    pub value: f64,
    /// For a mean, over how many samples. For a count, of how many, where it is a share of some.
    pub of: f64,
    pub run: String,
    /// The run it is compared with.
    pub other: Option<String>,
    pub model: Option<String>,
    /// The score, metric, setting or file.
    pub name: String,
    /// Which number of it, where it has several: `last`, `improved`, or a place in a file.
    pub part: String,
}

impl Fact {
    pub fn new(is: Is, run: &str, name: &str, value: f64) -> Self {
        Self {
            is,
            value,
            of: 0.0,
            run: run.to_owned(),
            other: None,
            model: None,
            name: name.to_owned(),
            part: String::new(),
        }
    }

    /// The same, for one of several numbers that go by its name.
    pub fn part(self, part: &str) -> Self {
        Self {
            part: part.to_owned(),
            ..self
        }
    }

    /// As it is told: what it is, whose, and its value.
    pub fn told(&self) -> Value {
        let mut told = json!({ "is": self.is.name(), "name": self.name, "run": self.run, "value": self.value });
        let part = Some(&self.part).filter(|part| !part.is_empty());
        for (field, value) in [
            ("part", part),
            ("other", self.other.as_ref()),
            ("model", self.model.as_ref()),
        ] {
            if let Some(value) = value {
                told[field] = json!(value);
            }
        }
        told
    }

    /// Whether it counts samples, or pairs of them.
    fn counts(&self) -> bool {
        self.is == Is::Count
            || (self.is == Is::Paired
                && self.part != "meanDelta"
                && !self.part.starts_with("interval95"))
    }

    /// Whether it is of a score: its mean, or how that differs.
    fn of_a_score(&self) -> bool {
        !self.counts()
            && matches!(
                self.is,
                Is::Mean | Is::Average | Is::Estimate | Is::Paired | Is::Difference
            )
    }

    /// Whether it can be how far one thing is from another.
    fn compares(&self) -> bool {
        (self.of_a_score() && self.is != Is::Mean) || matches!(self.is, Is::Output | Is::Log)
    }
}

/// The scores and metrics that go below zero or above one somewhere in the records. The others can be said as percentages.
fn not_shares<'a>(facts: impl Iterator<Item = &'a Fact>) -> HashSet<&'a str> {
    facts
        .filter(|fact| matches!(fact.is, Is::Mean | Is::Metric))
        .filter(|fact| !(0.0..=1.0).contains(&fact.value))
        .map(|fact| fact.name.as_str())
        .collect()
}

/// Whether a figure is this number, rounded as the figure is. `wide` is the scores that are no shares of one.
fn is_it(figure: &Figure, fact: &Fact, wide: &HashSet<&str>) -> bool {
    let near = |value: f64| (value.abs() - figure.value).abs() <= figure.slack * 1.02;
    let share = fact.value.abs() <= 1.0 && !wide.contains(fact.name.as_str());
    // Some scorers give shares of a hundred.
    let of_hundred = fact.of_a_score() && fact.value.abs() > 1.0;
    match figure.kind {
        Kind::Count => {
            (fact.counts() || matches!(fact.is, Is::Output | Is::Log | Is::Setting))
                && fact.value.abs() == figure.value
        }
        Kind::Share if fact.is == Is::Mean => {
            fact.of == figure.of && (fact.value * fact.of - figure.value).abs() < 1e-6
        }
        Kind::Share => fact.counts() && fact.of == figure.of && fact.value == figure.value,
        Kind::Times => fact.is == Is::Ratio && near(fact.value),
        Kind::Percent if fact.counts() => fact.of > 0.0 && near(100.0 * fact.value / fact.of),
        _ if fact.counts() => false,
        Kind::Decimal if fact.is == Is::Ratio => !figure.result && near(fact.value),
        _ if fact.is == Is::Ratio => false,
        Kind::Percent => {
            ((share || fact.is == Is::Change) && near(fact.value * 100.0))
                || (of_hundred && near(fact.value))
        }
        Kind::Points => {
            fact.compares()
                && ((share && near(fact.value * 100.0)) || (of_hundred && near(fact.value)))
        }
        Kind::Decimal if fact.is == Is::Change => false,
        // A table of percentages may leave out their sign.
        Kind::Decimal => {
            near(fact.value)
                || (figure.value > 1.0 && share && fact.of_a_score() && near(fact.value * 100.0))
        }
    }
}

/// How many of a figure's neighbors of the same precision are looked at on each side, and the share of them that may be
/// found in a file before finding the figure there says little.
const NEIGHBORS: i64 = 50;
const FOUND_BY_CHANCE: f64 = 0.2;

/// What the numbers of a file are multiplied by to compare them with a figure.
fn scale_of(figure: &Figure) -> f64 {
    if matches!(figure.kind, Kind::Percent | Kind::Points) {
        100.0
    } else {
        1.0
    }
}

/// The numbers of one file of a run, or of its log, by their size without a sign, each with its place among all.
struct Numbers<'a>(Vec<(usize, &'a Fact)>);

impl<'a> Numbers<'a> {
    /// Those whose size is between two others.
    fn between(&self, low: f64, high: f64) -> &[(usize, &'a Fact)] {
        let from = self.0.partition_point(|(_, fact)| fact.value.abs() < low);
        let to = self.0.partition_point(|(_, fact)| fact.value.abs() <= high);
        &self.0[from..to.max(from)]
    }

    /// The first of them that a figure is.
    fn first(&self, figure: &Figure, wide: &HashSet<&str>) -> Option<(usize, &'a Fact)> {
        let (scale, room) = (scale_of(figure), figure.slack * 1.1);
        let near = self.between((figure.value - room) / scale, (figure.value + room) / scale);
        near.iter()
            .filter(|(_, fact)| is_it(figure, fact, wide))
            .min_by_key(|(at, _)| *at)
            .copied()
    }

    /// Whether there are so many around a figure that one that was made up would likely be among them too: the weights of a
    /// layer, or a score for every sample.
    fn are_many_around(&self, figure: &Figure) -> bool {
        let (scale, step) = (scale_of(figure), figure.slack * 2.0);
        // There is nothing below zero.
        let below = ((figure.value / step).floor() as i64).min(NEIGHBORS);
        let enough = FOUND_BY_CHANCE * (below + 1 + NEIGHBORS) as f64;
        let reach = (NEIGHBORS as f64 + 1.0) * step;
        let near = self.between(
            (figure.value - reach) / scale,
            (figure.value + reach) / scale,
        );
        let mut around = HashSet::new();
        near.iter().any(|(_, fact)| {
            let cell = ((fact.value * scale).abs() - figure.value) / step;
            let cell = cell.round();
            cell.abs() <= NEIGHBORS as f64 && {
                around.insert(cell as i64);
                around.len() as f64 > enough
            }
        })
    }
}

/// The numbers of the records, laid out so that those near a figure are found without looking at each: there may be very
/// many in the files that runs wrote.
struct Shelf<'a> {
    few: Vec<(usize, &'a Fact)>,
    files: Vec<Numbers<'a>>,
}

impl<'a> Shelf<'a> {
    fn of(facts: &'a [Fact]) -> Self {
        let mut few = Vec::new();
        let mut files: Vec<Numbers<'a>> = Vec::new();
        let mut places: HashMap<(Is, &str, &str), usize> = HashMap::new();
        for (at, fact) in facts.iter().enumerate() {
            if !matches!(fact.is, Is::Output | Is::Log) {
                few.push((at, fact));
                continue;
            }
            let place = *places
                .entry((fact.is, fact.run.as_str(), fact.name.as_str()))
                .or_insert_with(|| {
                    files.push(Numbers(Vec::new()));
                    files.len() - 1
                });
            files[place].0.push((at, fact));
        }
        for file in &mut files {
            file.0
                .sort_by(|(_, left), (_, right)| left.value.abs().total_cmp(&right.value.abs()));
        }
        Self { few, files }
    }

    /// The number that a figure is which says most, among those that say much, or among those that say `little`: a result
    /// among the settings, a number that was only printed, or one of very many in a file.
    fn best(&self, figure: &Figure, wide: &HashSet<&str>, little: bool) -> Option<&'a Fact> {
        let says_little = |fact: &Fact| fact.is == Is::Setting && figure.result;
        let few = self
            .few
            .iter()
            .copied()
            .filter(|(_, fact)| says_little(fact) == little && is_it(figure, fact, wide));
        let files = self.files.iter().filter_map(|file| {
            let (at, fact) = file.first(figure, wide)?;
            let says_little = fact.is == Is::Log || file.are_many_around(figure);
            (says_little == little).then_some((at, fact))
        });
        few.chain(files)
            .min_by_key(|(at, fact)| (fact.is, *at))
            .map(|(_, fact)| fact)
    }
}

/// What the records say about one figure.
#[derive(Clone, Debug, PartialEq)]
pub enum Found<'a> {
    /// In a run the text is about.
    Here(&'a Fact),
    /// Only in another run.
    Elsewhere(&'a Fact),
    /// Only where a number that was made up could be found as well.
    Aside(&'a Fact),
    /// Nowhere, with the number of the runs the text is about that comes nearest, when one comes near.
    Nowhere(Option<&'a Fact>),
}

/// Looks for each figure among the numbers of the runs a text is about, and then among those of other runs.
pub fn look_for<'a>(figures: &[Figure], here: &'a [Fact], elsewhere: &'a [Fact]) -> Vec<Found<'a>> {
    let wide = not_shares(here.iter().chain(elsewhere));
    let (here, elsewhere) = (Shelf::of(here), Shelf::of(elsewhere));
    figures
        .iter()
        .map(|figure| {
            here.best(figure, &wide, false)
                .map(Found::Here)
                .or_else(|| elsewhere.best(figure, &wide, false).map(Found::Elsewhere))
                .or_else(|| here.best(figure, &wide, true).map(Found::Aside))
                .unwrap_or_else(|| Found::Nowhere(nearest(figure, &here.few, &wide)))
        })
        .collect()
}

/// The result closest to a figure that is not one: a digit mistyped, cut off instead of rounded, or from before a rerun.
fn nearest<'a>(
    figure: &Figure,
    facts: &[(usize, &'a Fact)],
    wide: &HashSet<&str>,
) -> Option<&'a Fact> {
    let (scale, shares) = match figure.kind {
        Kind::Decimal => (1.0, false),
        Kind::Percent | Kind::Points => (100.0, true),
        _ => return None,
    };
    let room = (figure.slack * 10.0).max(figure.value * 0.02);
    facts
        .iter()
        .map(|(_, fact)| *fact)
        .filter(|fact| fact.of_a_score() || fact.is == Is::Metric)
        .filter(|fact| !shares || !wide.contains(fact.name.as_str()))
        .map(|fact| (fact, ((fact.value * scale).abs() - figure.value).abs()))
        .filter(|(_, distance)| *distance <= room)
        .min_by(|left, right| left.1.total_cmp(&right.1))
        .map(|(fact, _)| fact)
}

/// What a run's samples add up to, as facts: from the summary the records give of it.
pub fn summary_facts(run: &str, summary: &Value) -> Vec<Fact> {
    let mut facts = Vec::new();
    let models = summary["models"].as_array().map_or(&[][..], Vec::as_slice);
    let mut total = 0.0;
    for tally in models {
        let model = tally["modelId"].as_str().map(str::to_owned);
        let mut add = |is: Is, name: &str, part: &str, value: f64, of: f64| {
            facts.push(Fact {
                of,
                model: model.clone(),
                ..Fact::new(is, run, name, value).part(part)
            });
        };
        let samples = tally["samples"].as_f64().unwrap_or(0.0);
        total += samples;
        add(Is::Count, "samples", "", samples, 0.0);
        for (kind, count) in tally["errors"].as_object().into_iter().flatten() {
            let count = count.as_f64().unwrap_or(0.0);
            add(Is::Count, "errors", kind, count, samples);
        }
        for (name, score) in tally["scores"].as_object().into_iter().flatten() {
            let (Some(mean), Some(count)) = (score["mean"].as_f64(), score["count"].as_f64())
            else {
                continue;
            };
            add(Is::Mean, name, "", mean, count);
            add(Is::Count, name, "scored", count, samples);
            // For a score of ones and zeros, how many had it.
            let sum = mean * count;
            if (sum - sum.round()).abs() < 1e-6 && sum >= 0.0 {
                add(Is::Count, name, "total", sum.round(), count);
                add(Is::Count, name, "rest", (count - sum).round(), count);
            }
        }
    }
    if models.len() > 1 {
        facts.push(Fact::new(Is::Count, run, "samples", total));
    }
    facts
}

/// The average of each score over an experiment's runs, given what each run adds up to, and the standard deviation between
/// them. Nothing for one run, whose mean stands for itself.
pub fn average_facts(runs: &[&[Fact]]) -> Vec<Fact> {
    let mut means: Vec<(&Fact, Vec<f64>)> = Vec::new();
    for fact in runs
        .iter()
        .flat_map(|facts| facts.iter())
        .filter(|fact| fact.is == Is::Mean)
    {
        let same = |known: &&mut (&Fact, Vec<f64>)| {
            (&known.0.name, &known.0.model) == (&fact.name, &fact.model)
        };
        match means.iter_mut().find(same) {
            Some((_, values)) => values.push(fact.value),
            None => means.push((fact, vec![fact.value])),
        }
    }
    let mut facts = Vec::new();
    for (first, values) in means.into_iter().filter(|(_, values)| values.len() > 1) {
        let count = values.len() as f64;
        let average = values.iter().sum::<f64>() / count;
        let squares: f64 = values.iter().map(|value| (value - average).powi(2)).sum();
        for (part, value) in [
            (format!("mean of {} runs", values.len()), average),
            (
                format!("deviation of {} runs", values.len()),
                (squares / (count - 1.0)).sqrt(),
            ),
        ] {
            facts.push(Fact {
                model: first.model.clone(),
                ..Fact::new(Is::Average, &first.run, &first.name, value).part(&part)
            });
        }
    }
    facts
}

/// How each score moved between two runs, or between the averages of two experiments' runs, for each model both have, or
/// for the only model of each.
pub fn difference_facts(left: &[Fact], right: &[Fact]) -> Vec<Fact> {
    let mut facts = Vec::new();
    let means = |facts: &[Fact]| -> Vec<Fact> {
        facts
            .iter()
            .filter(|fact| fact.is == Is::Mean || fact.part.starts_with("mean of "))
            .cloned()
            .collect()
    };
    let (left, right) = (means(left), means(right));
    let single = |facts: &[Fact]| {
        facts
            .iter()
            .all(|fact| facts.first().is_some_and(|first| first.model == fact.model))
    };
    let alone = single(&left) && single(&right);
    for before in &left {
        for after in &right {
            if before.name != after.name || !(alone || before.model == after.model) {
                continue;
            }
            let moved = after.value - before.value;
            let mut add = |is: Is, value: f64| {
                if value.is_finite() {
                    facts.push(Fact {
                        other: Some(after.run.clone()),
                        model: after.model.clone(),
                        ..Fact::new(is, &before.run, &before.name, value)
                    });
                }
            };
            add(Is::Difference, moved);
            add(Is::Change, moved / before.value.abs());
            add(Is::Change, moved / after.value.abs());
            add(Is::Ratio, after.value / before.value);
            add(Is::Ratio, before.value / after.value);
        }
    }
    facts
}

/// What comparing two runs sample by sample gave for a score, from the summary of the comparison.
pub fn paired_facts(
    (older, newer): (&str, &str),
    model: Option<&str>,
    scorer: &str,
    summary: &Value,
) -> Vec<Fact> {
    let pairs = summary["paired"].as_f64().unwrap_or(0.0);
    numbers_in(summary)
        .into_iter()
        .map(|(part, value)| Fact {
            of: if matches!(part.as_str(), "improved" | "regressed" | "unchanged") {
                pairs
            } else {
                0.0
            },
            other: Some(newer.to_owned()),
            model: model.map(str::to_owned),
            ..Fact::new(Is::Paired, older, scorer, value).part(&part)
        })
        .collect()
}

/// Every number in a JSON value, by where it stands: `ci.0`, `models.gpt2.accuracy`. The first so many, those of long lists
/// after the others.
pub fn numbers_in(value: &Value) -> Vec<(String, f64)> {
    let mut found = Vec::new();
    let mut waiting = vec![(String::new(), value)];
    let mut long = Vec::new();
    while found.len() < MOST_NUMBERS {
        if waiting.is_empty() {
            // One long list after another, each from its beginning.
            long.reverse();
            waiting.append(&mut long);
        }
        let Some((at, value)) = waiting.pop() else {
            break;
        };
        let inside = |key: &str| {
            if at.is_empty() {
                key.to_owned()
            } else {
                format!("{at}.{key}")
            }
        };
        match value {
            Value::Object(fields) => {
                waiting.extend(fields.iter().rev().map(|(key, value)| (inside(key), value)));
            }
            Value::Array(items) => {
                let room = MOST_NUMBERS - found.len();
                let items = items.iter().enumerate().take(room);
                let items = items.map(|(index, item)| (inside(&index.to_string()), item));
                if items.len() > LONG_LIST {
                    long.extend(items);
                } else {
                    waiting.extend(items.rev());
                }
            }
            Value::Number(_) => found.extend(score_number(value).map(|number| (at, number))),
            _ => {}
        }
    }
    found
}

/// Every number written in a text that is not JSON, such as a log or a table.
pub fn numbers_written(text: &str) -> Vec<f64> {
    NUMBER
        .find_iter(text)
        .filter_map(|number| read(number.as_str()))
        .map(|(value, _)| value)
        .take(MOST_NUMBERS)
        .collect()
}

/// A training metric's telling values, from each event's in order: its first, last, lowest and highest.
pub fn metric_facts(run: &str, events: impl Iterator<Item = Value>) -> Vec<Fact> {
    let mut series: Vec<(String, [f64; 4])> = Vec::new();
    for event in events {
        for (name, value) in event["values"].as_object().into_iter().flatten() {
            let Some(value) = score_number(value) else {
                continue;
            };
            match series.iter_mut().find(|(known, _)| known == name) {
                Some((_, [_, last, lowest, highest])) => {
                    *last = value;
                    *lowest = lowest.min(value);
                    *highest = highest.max(value);
                }
                None => series.push((name.clone(), [value; 4])),
            }
        }
    }
    let telling = ["first", "last", "lowest", "highest"];
    let mut facts = Vec::new();
    for (name, values) in series {
        for (which, value) in telling.into_iter().zip(values) {
            facts.push(Fact::new(Is::Metric, run, &name, value).part(which));
        }
    }
    facts
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A text's figures as `(kind, text)`; those that are no results in brackets.
    fn read_in(text: &str) -> Vec<(Kind, String)> {
        figures(text)
            .into_iter()
            .map(|figure| {
                let text = if figure.result {
                    figure.text
                } else {
                    format!("[{}]", figure.text)
                };
                (figure.kind, text)
            })
            .collect()
    }

    fn told(text: &str) -> Vec<String> {
        read_in(text).into_iter().map(|(_, text)| text).collect()
    }

    #[test]
    fn a_texts_figures_are_found_however_they_are_written() {
        let text = "Accuracy rose from **0.71** to 0.783 (+7.3 points, 95% CI [0.012, 0.13]), or by 10.3 %.\n\
                    On 1,204 samples (n = 1204), 93 of 120 questions and 45/50 items were right; loss fell to 1.2e-3.\n\
                    準確率從0.55提升到61％，增加6個百分點，共 120 個樣本。It is 1.5x faster.\n\
                    | baseline | 0.42 | −0.08 |";
        assert_eq!(
            read_in(text),
            [
                (Kind::Decimal, "0.71"),
                (Kind::Decimal, "0.783"),
                (Kind::Points, "+7.3 points"),
                (Kind::Decimal, "0.012"),
                (Kind::Decimal, "0.13"),
                (Kind::Percent, "10.3 %"),
                (Kind::Count, "1,204 samples"),
                (Kind::Count, "1204"),
                (Kind::Share, "93 of 120"),
                (Kind::Share, "45/50"),
                (Kind::Decimal, "1.2e-3"),
                (Kind::Decimal, "0.55"),
                (Kind::Percent, "61％"),
                (Kind::Points, "6個百分點"),
                (Kind::Count, "120 個樣本"),
                (Kind::Times, "[1.5x]"),
                (Kind::Decimal, "0.42"),
                (Kind::Decimal, "−0.08"),
            ]
            .map(|(kind, text)| (kind, text.to_owned()))
        );
    }

    #[test]
    fn figures_in_the_ways_papers_write_them_are_read() {
        for (text, expected) in [
            ("$0.65_{\\pm 0.02}$", vec!["0.65", "0.02"]),
            ("$0.65^{+0.02}_{-0.03}$", vec!["0.65", "+0.02", "-0.03"]),
            ("a loss of 1.2 × 10⁻³", vec!["1.2 × 10⁻³"]),
            ("$1.2 \\times 10^{-3}$", vec!["1.2 × 10^{-3}"]),
            (
                "1.2 x 10^-3 and 1.2×10<sup>-3</sup>",
                vec!["1.2 x 10^-3", "1.2×10<sup>-3"],
            ),
            ("lr 3 × 10⁻⁴", vec!["[3 × 10⁻⁴]"]),
            ("0.65 w/o tuning", vec!["0.65"]),
            ("從 61～69%", vec!["61", "69%"]),
            ("a tensor of 1.5 × 3", vec![]),
            ("1.2 × 10⁶ tokens and 0.7 W", vec![]),
        ] {
            assert_eq!(told(text), expected, "{text}");
        }
        let [figure] = &figures("1.2 × 10⁻³")[..] else {
            panic!("one figure");
        };
        assert!((figure.value - 0.0012).abs() < 1e-12 && (figure.slack - 0.00005).abs() < 1e-12);
    }

    #[test]
    fn what_was_passed_over_is_told() {
        let (found, passed) = stated(
            "Fine-tuning improves accuracy by 0.31, p < 0.05, with Python 3.12 at 95% CI, on 2026-01-02 in v1.2.3.",
        );
        assert_eq!(
            found
                .iter()
                .map(|figure| figure.text.as_str())
                .collect::<Vec<_>>(),
            ["0.31"]
        );
        assert_eq!(passed, ["0.05", "3.12", "95%"]);
    }

    #[test]
    fn a_result_beside_a_long_list_is_read_and_the_list_after_it() {
        let weights: Vec<f64> = (0..20_000).map(f64::from).collect();
        let found = numbers_in(&json!({ "weights": weights, "auc": 0.93, "few": [1, 2] }));
        assert_eq!(found.len(), MOST_NUMBERS);
        assert_eq!(
            found[..3]
                .iter()
                .map(|(at, _)| at.as_str())
                .collect::<Vec<_>>(),
            ["auc", "few.0", "few.1"]
        );
        assert_eq!(found[3], ("weights.0".to_owned(), 0.0));
        assert!(
            numbers_in(&json!([[1, 2], [3]]))
                .iter()
                .map(|(at, _)| at.as_str())
                .eq(["0.0", "0.1", "1.0"])
        );
    }

    #[test]
    fn many_numbers_are_looked_through_in_no_time() {
        let facts: Vec<Fact> = (0..60)
            .flat_map(|file| {
                (0..5_000).map(move |at| {
                    let value = f64::from((at * 7919 + file * 31) % 100_003) / 100_003.0;
                    Fact::new(Is::Output, "run_a", &format!("layer{file}.json"), value)
                })
            })
            .chain([Fact::new(Is::Output, "run_a", "result.json", 0.4712)])
            .collect();
        let text: String = (0..50)
            .map(|at| format!("It is 0.{:02}. ", 10 + at))
            .collect();
        let stated = figures(&format!("{text} The AUC is 0.4712."));
        let begun = std::time::Instant::now();
        let found = look_for(&stated, &facts, &[]);
        assert!(begun.elapsed().as_secs() < 20, "{:?}", begun.elapsed());
        let aside = found
            .iter()
            .filter(|found| matches!(found, Found::Aside(_)));
        assert_eq!(aside.count(), 49, "0.47 is the result, rounded");
        assert!(matches!(found[50], Found::Here(fact) if fact.name == "result.json"));
    }

    #[test]
    fn a_difference_after_by_and_a_figure_after_before_are_looked_at() {
        for (text, before) in [
            ("accuracy improves by ", true),
            ("beats the baseline by ", true),
            ("released under CC BY ", false),
        ] {
            assert_eq!(!VERSION.is_match(text), before, "{text}");
        }
        for (text, looked_at) in [
            ("微調前 ", true),
            ("微調之前是 ", true),
            ("前 ", false),
            ("取前 ", true),
        ] {
            assert_eq!(!SETTING.is_match(text), looked_at, "{text}");
        }
    }

    #[test]
    fn digits_that_are_no_results_are_passed_over() {
        for text in [
            "Llama-3.1-8B, GPT-3.5, Qwen2.5-7B, Claude Opus 5.6 and Python 3.12 with torch==2.5.1",
            "See Section 3.2, Table 4.1, 圖 2.3 and arXiv 2211.00593v2 or doi 10.18653/v1/2024.acl-long.12",
            "Frozen on 2026-12-23 at 12:30:45.5 as version_0123456789abcdef; see https://x.org/a/0.87",
            "## 3.2 Results\n1.2 Method\n",
            "It took 3.5 hours, 12.4 GB and $0.375, at p < 0.05",
            "```\nacc = 0.91\n```\nRun `python eval.py --lr 0.01 --top 0.95`",
            "In 2025 we ran 12 layers for 3 epochs, 5 seeds",
            "3.5 GPU-hours, 3.5 個小時, 2.4 million examples, 1.5 B parameters, 1.2 萬筆",
            "Apache 2.0, CC BY 4.0, GPL-3.0, 見 3.2 節 and Table 4.1",
            "95% bootstrap CI, 95% paired t interval, 95% 區間, 95% 的信賴區間, 95% Wilson interval",
            "[the paper](https://a.b/0.12) and a 3x3 grid",
        ] {
            assert_eq!(told(text), [""; 0], "{text}");
        }
        // A setting and a bare fraction are kept, but only to be mentioned when the records have them.
        assert_eq!(
            told(
                "temperature 0.7, lr = 0.01, `0.93`, a 80/90 split, the top 10% at the 95% level, all 100%"
            ),
            ["[0.7]", "[0.01]", "0.93", "[80/90]", "[10%]", "[100%]"]
        );
    }

    #[test]
    fn a_figure_is_shown_with_the_words_around_it() {
        let long = format!(
            "{} mean accuracy of **0.873** on the held-out half {}",
            "before ".repeat(20),
            "after ".repeat(20)
        );
        let [figure] = &figures(&long)[..] else {
            panic!()
        };
        assert_eq!(
            figure.context,
            "…before before mean accuracy of 0.873 on the held-out half after after…"
        );
        assert_eq!(figures("| new | 0.5 |")[0].context, "new · 0.5");
    }

    /// Two runs of ones and zeros: 71 and 78 right of 100.
    fn records() -> (Vec<Fact>, Vec<Fact>) {
        let run = |id: &str, mean: f64| {
            summary_facts(
                id,
                &json!({ "models": [{ "modelId": "m", "samples": 100, "errors": { "infrastructure": 2 }, "scores": { "correct": { "mean": mean, "count": 100 } } }] }),
            )
        };
        (run("run_a", 0.71), run("run_b", 0.78))
    }

    #[test]
    fn a_figure_is_found_as_it_was_rounded_in_the_runs_the_text_is_about_first() {
        let (a, b) = records();
        let mut here = a.clone();
        here.extend(difference_facts(&a, &b));
        let find = |text: &str| -> String {
            let figures = figures(text);
            let [figure] = &figures[..] else {
                panic!("{text}: {figures:?}")
            };
            match look_for(std::slice::from_ref(figure), &here, &b).remove(0) {
                Found::Here(fact) => format!("{} {}", fact.is.name(), fact.name),
                Found::Elsewhere(fact) => format!("elsewhere {} {}", fact.run, fact.name),
                Found::Aside(fact) => format!("aside {}", fact.is.name()),
                Found::Nowhere(near) => format!("nowhere {}", near.map_or(0.0, |fact| fact.value)),
            }
        };
        for (text, found) in [
            ("0.71", "mean correct"),
            ("71%", "mean correct"),
            ("71.0", "mean correct"),
            ("0.7", "mean correct"),
            ("71 of 100", "mean correct"),
            ("71 samples", "count correct"),
            ("29 samples", "count correct"),
            ("29 of 100 were wrong", "count correct"),
            ("29% were wrong", "count correct"),
            ("2% ended in an error", "count errors"),
            ("100 samples", "count samples"),
            ("7 points", "difference correct"),
            ("+0.07", "difference correct"),
            ("9.9%", "change correct"),
            ("1.1x", "ratio correct"),
            ("1.10 times the first", "ratio correct"),
            ("1.10 倍", "ratio correct"),
            ("0.78", "elsewhere run_b correct"),
            ("0.72", "nowhere 0.71"),
            ("0.91", "nowhere 0"),
            ("72 of 100", "nowhere 0"),
        ] {
            assert_eq!(find(text), found, "{text}");
        }
    }

    #[test]
    fn a_figure_is_read_through_the_marks_around_it() {
        for (text, expected) in [
            ("accuracy from 71.0% -> 94.5%", &["71.0%", "94.5%"][..]),
            ("0.71 => 0.94, or 0.71 → 0.95", &["0.71", "0.94", "0.95"]),
            ("before 0.71<br>after 0.94", &["0.71", "0.94"]),
            ("<td>0.98</td><td>99.1%</td>", &["0.98", "99.1%"]),
            ("> It got 0.98", &["0.98"]),
            (
                "at p < 0.01, it went from 0.98 to 0.99 (Δ > 0)",
                &["0.98", "0.99"],
            ),
            ("0.99 on the held-out half", &["0.99"]),
            (
                "a mean of $0.99$ and $99.0\\%$, $0.71 \\pm 0.02$",
                &["0.99", "99.0%", "0.71", "0.02"],
            ),
            ("it costs $0.375, and $0.5 - $0.9 an hour", &[]),
            (
                "**99.0**% and **0.5** points, `0.93`",
                &["99.0%", "0.5 points", "0.93"],
            ),
            ("99\u{a0}% and 98\u{202f}%", &["99 %", "98 %"]),
            ("accuracy:0.71 and qwen:7.5", &["0.71"]),
            (
                "Llama (0.98) beats Qwen (0.99), and Llama 3.1 is a name",
                &["0.98", "0.99"],
            ),
            ("原版 98.0%，微調版 99.0%", &["98.0%", "99.0%"]),
            (
                "思考模式 99.0%，代表 97.0%，見表 4.1 與 3.2 節",
                &["99.0%", "97.0%"],
            ),
            (
                "依 https://arxiv.org/abs/2211.00593，準確率 0.87",
                &["0.87"],
            ),
            (
                "190 of 200 questions right, 30 points more",
                &["190 of 200", "30 points"],
            ),
            (
                "200 題答對 190 題，多了 30 個百分點",
                &["200 題", "190 題", "30 個百分點"],
            ),
            ("a threshold of 0.99, and the mean was 0.99", &["0.99"]),
        ] {
            assert_eq!(told(text), expected, "{text}");
        }
        let figure = figures("a threshold of 0.99, and the mean was 0.99").remove(0);
        assert!(figure.result);
    }

    #[test]
    fn a_unit_written_once_is_both_numbers() {
        for (text, expected) in [
            (
                "95% CI 64.7–77.3%",
                &[(Kind::Percent, "64.7"), (Kind::Percent, "77.3%")][..],
            ),
            (
                "71.0% (64.7–77.3)",
                &[
                    (Kind::Percent, "71.0%"),
                    (Kind::Percent, "64.7"),
                    (Kind::Percent, "77.3"),
                ],
            ),
            (
                "+6.5 points, 95% CI [0.7, 12.3]",
                &[
                    (Kind::Points, "+6.5 points"),
                    (Kind::Points, "0.7"),
                    (Kind::Points, "12.3"),
                ],
            ),
            (
                "71.0% (0.65–0.77)",
                &[
                    (Kind::Percent, "71.0%"),
                    (Kind::Decimal, "0.65"),
                    (Kind::Decimal, "0.77"),
                ],
            ),
            (
                "it rose from 70 to 95%",
                &[(Kind::Percent, "70"), (Kind::Percent, "95%")],
            ),
            ("in 2024 and 95% of it", &[(Kind::Percent, "95%")]),
            (
                "0.71 (loss 1.31) and 0.8 to 95% CI",
                &[
                    (Kind::Decimal, "0.71"),
                    (Kind::Decimal, "1.31"),
                    (Kind::Decimal, "0.8"),
                ],
            ),
        ] {
            let expected: Vec<(Kind, String)> = expected
                .iter()
                .map(|(kind, text)| (*kind, (*text).to_owned()))
                .collect();
            assert_eq!(read_in(text), expected, "{text}");
        }
    }

    #[test]
    fn a_figure_far_into_a_line_is_shown_whatever_space_is_before_it() {
        for space in ['\u{3000}', '\u{a0}', '\u{202f}', ' '] {
            let text = format!(
                "在這一輪比較過的所有設定與條件之中，經過逐題核對之後，基準模型在保留的題目上的準確率{space}0.71 比較低"
            );
            let [figure] = &figures(&text)[..] else {
                panic!("{text}")
            };
            assert!(figure.context.contains("0.71 比較低"), "{}", figure.context);
        }
    }

    #[test]
    fn an_experiments_runs_are_averaged_and_two_averages_compared() {
        let run = |id: &str, mean: f64| {
            vec![
                Fact::new(Is::Mean, id, "correct", mean),
                Fact::new(Is::Count, id, "samples", 100.0),
            ]
        };
        let (a1, a2, b1, b2) = (
            run("a1", 0.70),
            run("a2", 0.74),
            run("b1", 0.80),
            run("b2", 0.82),
        );
        let (a, b) = (average_facts(&[&a1, &a2]), average_facts(&[&b1, &b2]));
        let told: Vec<(&str, f64)> = a
            .iter()
            .map(|fact| (fact.part.as_str(), (fact.value * 1e4).round() / 1e4))
            .collect();
        assert_eq!(
            told,
            [("mean of 2 runs", 0.72), ("deviation of 2 runs", 0.0283)]
        );
        let moved = difference_facts(&a, &b);
        assert_eq!(
            (moved[0].is, (moved[0].value * 1e4).round()),
            (Is::Difference, 900.0)
        );
        assert!(average_facts(&[&a1]).is_empty());
    }

    #[test]
    fn a_number_that_one_made_up_could_be_too_is_no_proof() {
        let (a, b) = records();
        let mut here = a.clone();
        here.extend(difference_facts(&a, &b));
        here.extend(paired_facts(
            ("run_a", "run_b"),
            None,
            "correct",
            &json!({ "paired": 100, "improved": 13, "regressed": 6, "meanDelta": 0.07 }),
        ));
        for (name, value) in [("top_p", 0.95), ("temperature", 0.7), ("seed", 1.0)] {
            here.push(Fact::new(Is::Setting, "run_a", name, value));
        }
        here.push(Fact::new(Is::Log, "run_a", "stdout", 0.64));
        here.push(Fact::new(Is::Output, "run_a", "analysis.json", 0.9137).part("auc"));
        for index in 0..400 {
            let weight = Fact::new(
                Is::Output,
                "run_a",
                "probes.json",
                f64::from(index) * 0.0025,
            );
            here.push(weight.part(&format!("weights.{index}")));
        }
        let find = |text: &str| -> &str {
            let figures = figures(text);
            match look_for(&figures[..1], &here, &[]).remove(0) {
                Found::Here(fact) => fact.is.name(),
                Found::Aside(_) => "aside",
                _ => "nowhere",
            }
        };
        for (text, found) in [
            // Results that were made up, which only a setting, a log or a count of something else has.
            ("it reached 95%", "aside"),
            ("it reached 64%", "aside"),
            ("it reached 0.62", "aside"),
            ("13 points", "aside"),
            ("200%", "nowhere"),
            // The same numbers, said of what they are.
            ("with top_p 0.95", "setting"),
            ("13 questions improved", "paired"),
            ("13 of 100 improved", "paired"),
            ("13% improved", "paired"),
            ("an AUC of 0.9137", "output"),
        ] {
            assert_eq!(find(text), found, "{text}");
        }
    }

    #[test]
    fn a_percentage_is_only_of_what_can_be_a_share() {
        let (a, _) = records();
        let mut facts = a;
        for (is, name, value) in [
            (Is::Mean, "logit_diff", 0.42),
            (Is::Mean, "logit_diff", 2.87),
            (Is::Metric, "loss", 0.65),
            (Is::Metric, "loss", 2.31),
            (Is::Metric, "rate", 0.0162),
        ] {
            facts.push(Fact::new(is, "run_a", name, value));
        }
        let found = |text: &str| {
            let figures = figures(text);
            match look_for(&figures[..1], &facts, &[]).remove(0) {
                Found::Here(fact) => fact.name.clone(),
                Found::Nowhere(Some(fact)) => format!("near {}", fact.name),
                _ => String::new(),
            }
        };
        assert_eq!(["42%", "65%", "1.62"].map(found), ["", "", ""]);
        assert_eq!(
            ["0.42", "0.65", "1.6%", "71.0", "70%"].map(found),
            ["logit_diff", "loss", "rate", "correct", "near correct"]
        );
    }

    #[test]
    fn numbers_come_out_of_files_logs_and_curves() {
        let found = numbers_in(
            &json!({ "delta": 0.07, "ci": [0.01, 0.13], "note": "0.5", "by": { "gpt2": true } }),
        );
        assert_eq!(
            found,
            [("delta", 0.07), ("ci.0", 0.01), ("ci.1", 0.13)]
                .map(|(at, value)| (at.to_owned(), value))
        );
        assert_eq!(
            numbers_written("step 3: loss=0.431, 1,000 left"),
            [3.0, 0.431, 1000.0]
        );
        let events = [2.5, 0.4, 0.6].map(|loss| json!({ "step": 1, "values": { "loss": loss } }));
        let facts = metric_facts("run_a", events.into_iter());
        let told: Vec<(&str, &str, f64)> = facts
            .iter()
            .map(|fact| (fact.name.as_str(), fact.part.as_str(), fact.value))
            .collect();
        assert_eq!(
            told,
            [
                ("loss", "first", 2.5),
                ("loss", "last", 0.6),
                ("loss", "lowest", 0.4),
                ("loss", "highest", 2.5)
            ]
        );
    }

    #[test]
    fn records_are_named_once_in_order() {
        assert_eq!(
            records_named(
                "run_b1b1b1b1b1b1b1b1 beat run_a2a2a2a2 (version_c3c3c3c3c3c3c3c3), as run_b1b1b1b1b1b1b1b1 shows; not run_eval.py, run_id or run_sweep"
            ),
            [
                "run_b1b1b1b1b1b1b1b1",
                "run_a2a2a2a2",
                "version_c3c3c3c3c3c3c3c3"
            ]
        );
        assert!(
            is_whole_identifier("run_b1b1b1b1b1b1b1b1") && !is_whole_identifier("run_a2a2a2a2")
        );
    }
}
