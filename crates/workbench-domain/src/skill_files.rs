//! A skill's file: a name, a description and instructions an agent loads only when a task calls for them.
use std::sync::LazyLock;

use regex::Regex;

use crate::context::shares;
use crate::js;

/// Characters of a SKILL.md handed to the model.
pub const SKILL_LIMIT: usize = 40_000;
/// Characters of the skill list in the system prompt.
pub const SKILL_LIST_LIMIT: usize = 4_000;

static NAME: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new("^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$").expect("this pattern is valid")
});
static FRONTMATTER: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^---\r?\n((?s:.*?))\r?\n---\r?\n?").expect("this pattern is valid")
});
static PAIR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^([A-Za-z_-]+):\s*(.*)$").expect("this pattern is valid"));
/// What stands after a key whose value is on the lines below it: folded or kept line by line, with YAML's marks for its
/// end and indentation.
static BLOCK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^[>|][0-9+-]*$").expect("this pattern is valid"));
static PARAGRAPH: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\r?\n\r?\n").expect("this pattern is valid"));
static SPACES: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\s+").expect("this pattern is valid"));

/// Whether a skill or command may have this name.
pub fn valid_name(name: &str) -> bool {
    NAME.is_match(name)
}

/// A parsed skill file.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedSkill {
    pub name: String,
    pub description: String,
    pub body: String,
}

/// The top-level fields of a file's frontmatter, each as one line of text. Lines indented under a key belong to its value,
/// as in `description: >-` with the text below it, which is how many skills write a long description.
fn fields(frontmatter: &str) -> Vec<(String, String)> {
    /// A field, and whether its value is a block of text, in which nothing is a quote's or a comment's mark.
    struct Field {
        key: String,
        value: String,
        block: bool,
    }
    let mut fields: Vec<Field> = Vec::new();
    // Whether an indented line belongs to the last field. A key this does not read has lines of its own.
    let mut open = false;
    for line in frontmatter.split('\n') {
        let line = line.strip_suffix('\r').unwrap_or(line);
        if let Some(pair) = PAIR.captures(line) {
            let value = js::trim(&pair[2]);
            let block = BLOCK.is_match(value);
            fields.push(Field {
                key: pair[1].to_lowercase(),
                value: if block { "" } else { value }.to_owned(),
                block,
            });
            open = true;
        } else if !line.starts_with([' ', '\t']) {
            open &= line.is_empty() || line.starts_with('#');
        } else if let Some(field) = fields.last_mut().filter(|_| open) {
            let line = js::trim(line);
            if line.is_empty() || (!field.block && line.starts_with('#')) {
                continue;
            }
            if !field.value.is_empty() {
                field.value.push(' ');
            }
            field.value.push_str(line);
        }
    }
    let read = |field: Field| {
        let value = js::trim(&field.value);
        let value = if field.block { value } else { unquoted(value) };
        (field.key, value.to_owned())
    };
    fields.into_iter().map(read).collect()
}

/// The frontmatter of a SKILL.md (`name:` and `description:`), and the body after it.
pub fn parse_skill(text: &str, fallback_name: &str) -> ParsedSkill {
    let mut body = text;
    let (mut name, mut description) = (None, None);
    if let Some(found) = FRONTMATTER.captures(text) {
        body = &text[found[0].len()..];
        for (key, value) in fields(&found[1]) {
            match key.as_str() {
                "name" => name = Some(value),
                "description" => description = Some(value),
                _ => {}
            }
        }
    }
    // Without frontmatter: the first paragraph that is not a heading describes the skill.
    let description = description
        .filter(|text| !text.is_empty())
        .unwrap_or_else(|| {
            PARAGRAPH
                .split(body)
                .map(js::trim)
                .find(|part| !part.is_empty() && !part.starts_with('#'))
                .map(|part| js::prefix(&SPACES.replace_all(part, " "), 300).to_owned())
                .unwrap_or_default()
        });
    ParsedSkill {
        name: name
            .filter(|name| valid_name(name))
            .unwrap_or_else(|| fallback_name.to_owned()),
        description,
        body: js::trim(body).to_owned(),
    }
}

/// A value with one quote mark taken off each end that has one.
fn unquoted(value: &str) -> &str {
    let value = value.strip_prefix(['"', '\'']).unwrap_or(value);
    value.strip_suffix(['"', '\'']).unwrap_or(value)
}

/// Cuts descriptions that do not all fit in `room` characters, each to an even share of it, with what the short ones leave
/// going to the longer ones. A list of many skills then still names every one.
pub fn share_out<'a>(descriptions: impl Iterator<Item = &'a mut String>, room: usize) {
    let descriptions: Vec<&mut String> = descriptions.collect();
    let lengths: Vec<usize> = descriptions.iter().map(|text| js::length(text)).collect();
    for ((description, length), share) in descriptions
        .into_iter()
        .zip(&lengths)
        .zip(shares(&lengths, room))
    {
        if share < *length {
            let kept = js::trim_end(js::prefix(description, share.saturating_sub(1))).to_owned();
            *description = format!("{kept}…");
        }
    }
}

/// The skills section of the system prompt: names and descriptions only.
pub fn skills_prompt(skills: &[(String, String)]) -> String {
    if skills.is_empty() {
        return String::new();
    }
    let mut lines: Vec<String> = Vec::new();
    let mut used = 0;
    for (name, description) in skills {
        let shown = if description.is_empty() {
            "(no description)"
        } else {
            description
        };
        let line = format!("- {name}: {shown}");
        let length = js::length(&line);
        if used + length > SKILL_LIST_LIMIT {
            lines.push(format!(
                "- …and {} more (call skill with a name to load one)",
                skills.len() - lines.len()
            ));
            break;
        }
        lines.push(line);
        used += length;
    }
    format!(
        "# Skills\nInstructions for particular tasks, loaded on demand. When a task matches one, call the `skill` tool with its name before starting, and follow it.\n{}",
        lines.join("\n")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_description_written_below_its_key_is_read_as_one_line() {
        let read = |frontmatter: &str| {
            parse_skill(
                &format!("---\nname: notes\n{frontmatter}\n---\n\nThe steps."),
                "x",
            )
        };
        for frontmatter in [
            "description: >-\n  Reads: the notes\n  and sorts them.\nlicense: MIT",
            "description: |\r\n    Reads: the notes\r\n\r\n    and sorts them.\r",
            "description: Reads: the notes\n  and sorts them.\nmetadata:\n  name: other\n  description: other",
            "description: \"Reads: the notes\n  and sorts them.\"",
        ] {
            let skill = read(frontmatter);
            assert_eq!(
                skill.description, "Reads: the notes and sorts them.",
                "{frontmatter}"
            );
            assert_eq!(
                (skill.name.as_str(), skill.body.as_str()),
                ("notes", "The steps.")
            );
        }
        // Lines under a key this does not read are that key's, and a comment is nobody's.
        for frontmatter in [
            "description: Reads.\nmcp2:\n  command: npx",
            "description: Reads.\n# a comment\n  # and another\nallowed tools:\n  - a",
            "description: Reads.\n\"quoted key\":\n  x: y",
        ] {
            assert_eq!(read(frontmatter).description, "Reads.", "{frontmatter}");
        }
        // In a block a quote and a hash are text like any other.
        let block = read("description: >-\n  Read when asked for\n  # headings or \"notes\"");
        assert_eq!(
            block.description,
            "Read when asked for # headings or \"notes\""
        );
        // With nothing below the key, the first paragraph says it, as for a file without a description.
        assert_eq!(read("description: >-").description, "The steps.");
    }

    #[test]
    fn a_long_list_names_every_skill_and_shortens_the_longest_descriptions() {
        let mut texts = ["x".repeat(400), "short".to_owned(), "y".repeat(400)];
        share_out(texts.iter_mut(), 205);
        assert_eq!(texts[1], "short");
        assert_eq!(texts[0], format!("{}…", "x".repeat(99)));
        assert_eq!(
            texts.iter().map(|text| js::length(text)).sum::<usize>(),
            205
        );
        let mut fitting = ["a".to_owned(), "b".to_owned()];
        share_out(fitting.iter_mut(), 2);
        assert_eq!(fitting, ["a", "b"]);
    }
}
