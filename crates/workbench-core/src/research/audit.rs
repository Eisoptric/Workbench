//! Recompute a declared paired mean from sealed scores, independently of the experimental program.
use serde_json::{Value, json};
use std::path::Path;
use tokio::io::AsyncReadExt;
use workbench_domain::research::{score_number, sha256_hex};

/// Python Random(integer) uses MT19937's init_by_array with little-endian 32-bit words.
/// Keep this sampler local to numerical resampling; it never generates credentials.
struct Sampler {
    state: [u32; 624],
    index: usize,
}
impl Sampler {
    fn new(seed: u64) -> Self {
        let mut s = [0u32; 624];
        s[0] = 19650218;
        for i in 1..624 {
            s[i] = 1812433253u32
                .wrapping_mul(s[i - 1] ^ (s[i - 1] >> 30))
                .wrapping_add(i as u32);
        }
        let mut i = 1;
        for k in 0..1247 {
            let x = s[i - 1] ^ (s[i - 1] >> 30);
            s[i] = if k < 624 {
                let j = if seed > u32::MAX as u64 { k % 2 } else { 0 };
                (s[i] ^ x.wrapping_mul(1664525))
                    .wrapping_add((seed >> (32 * j)) as u32)
                    .wrapping_add(j)
            } else {
                (s[i] ^ x.wrapping_mul(1566083941)).wrapping_sub(i as u32)
            };
            i += 1;
            if i == 624 {
                s[0] = s[623];
                i = 1;
            }
        }
        s[0] = 1 << 31;
        Self {
            state: s,
            index: 624,
        }
    }
    fn word(&mut self) -> u32 {
        if self.index == 624 {
            let s = &mut self.state;
            for i in 0..624 {
                let y = (s[i] & 0x80000000) | (s[(i + 1) % 624] & 0x7fffffff);
                s[i] = s[(i + 397) % 624] ^ (y >> 1) ^ if y & 1 == 1 { 0x9908b0df } else { 0 };
            }
            self.index = 0;
        }
        let mut y = self.state[self.index];
        self.index += 1;
        y ^= y >> 11;
        y ^= (y << 7) & 0x9d2c5680;
        y ^= (y << 15) & 0xefc60000;
        y ^ (y >> 18)
    }
    fn draw(&mut self) -> f64 {
        ((self.word() >> 5) as f64 * 67108864.0 + (self.word() >> 6) as f64) / 9007199254740992.0
    }
}

/// Only regular files in this run, with a hard cap even if a file grows.
async fn bytes(path: &Path, limit: u64) -> Option<Vec<u8>> {
    let meta = tokio::fs::symlink_metadata(path).await.ok()?;
    if !meta.is_file() || meta.len() > limit {
        return None;
    }
    let mut data = vec![];
    tokio::fs::File::open(path)
        .await
        .ok()?
        .take(limit + 1)
        .read_to_end(&mut data)
        .await
        .ok()?;
    (data.len() as u64 <= limit).then_some(data)
}

/// Require the same bytes as the seal. The reported interval is an untrusted claim.
pub(super) async fn check(dir: &Path, version: &Value, seal: &Value) -> Option<Value> {
    let spec = version.pointer("/evaluation/analysis")?.clone();
    let missing = json!({"state":"unchecked","reason":"Unsupported design, missing score, incomplete sample set or budget exceeded"});
    let Some(data) = bytes(&dir.join("samples.jsonl"), 32 * 1024 * 1024).await else {
        return Some(missing);
    };
    if seal["samplesSha256"] != sha256_hex(&data) {
        return Some(missing);
    }
    let written = dir.join("written");
    let reported = if super::is_link(&written).await {
        None
    } else {
        bytes(&written.join("analysis.json"), 65536)
            .await
            .and_then(|b| serde_json::from_slice(&b).ok())
    };
    Some(
        tokio::task::spawn_blocking(move || {
            calculate(&spec, &data, &reported.unwrap_or(Value::Null))
        })
        .await
        .ok()
        .flatten()
        .unwrap_or(missing),
    )
}

/// A pair is a single row with a unique sample ID. No silent exclusions, trial pooling or model mixing.
fn calculate(spec: &Value, data: &[u8], claim: &Value) -> Option<Value> {
    if spec["method"] != "paired-mean-python-choices" || spec["unit"] != "pair" {
        return None;
    }
    let score = spec["score"].as_str()?;
    let count = spec["count"].as_u64()?;
    let repeats = spec["resamples"].as_u64()?;
    let lo = spec["quantiles"][0].as_f64()?;
    let hi = spec["quantiles"][1].as_f64()?;
    if !(2..=100000).contains(&count)
        || !(100..=100000).contains(&repeats)
        || count * repeats > 20000000
        || !(0.0 < lo && lo < hi && hi < 1.0)
    {
        return None;
    }
    let mut sampler = Sampler::new(spec["seed"].as_u64()?);
    let mut scores = vec![];
    let mut ids = std::collections::HashSet::new();
    for line in std::str::from_utf8(data).ok()?.lines() {
        let row: Value = serde_json::from_str(line).ok()?;
        if !row["error"].is_null() || !ids.insert(row["sampleId"].as_str()?.to_owned()) {
            return None;
        }
        scores.push(score_number(&row["scores"][score])?);
        if scores.len() as u64 > count {
            return None;
        }
    }
    if scores.len() as u64 != count {
        return None;
    }
    let n = count as f64;
    let mean = scores.iter().sum::<f64>() / n;
    let mut means: Vec<f64> = (0..repeats)
        .map(|_| {
            (0..count)
                .map(|_| scores[(sampler.draw() * n) as usize])
                .sum::<f64>()
                / n
        })
        .collect();
    if !mean.is_finite() || means.iter().any(|x| !x.is_finite()) {
        return None;
    }
    means.sort_unstable_by(f64::total_cmp);
    let q = |p: f64| {
        let at = p * (repeats - 1) as f64;
        means[at.floor() as usize] * (1.0 - at.fract()) + means[at.ceil() as usize] * at.fract()
    };
    let close = |a: f64, b: f64| (a - b).abs() <= 1e-9 * b.abs().max(1e-6);
    let reported = [
        claim["delta"].as_f64(),
        claim["ci"][0].as_f64(),
        claim["ci"][1].as_f64(),
    ];
    let state = match reported {
        [Some(m), Some(l), Some(h)] if close(m, mean) && close(l, q(lo)) && close(h, q(hi)) => {
            "matched"
        }
        [Some(_), Some(_), Some(_)] => "mismatch",
        _ => "recomputed",
    };
    Some(json!({"state":state,"mean":mean,"ci":[q(lo),q(hi)],"reported":reported,"spec":spec}))
}

/// An approval is a new finding tied to the exact run, sealed bytes and frozen version.
impl crate::Kernel {
    pub(super) async fn reviewed_analysis(
        &self,
        project: &str,
        input: &Value,
    ) -> Result<Value, crate::CoreError> {
        let error = || {
            crate::CoreError::new(
                409,
                "Review needs an intact, locally recomputed result and a reviewer.",
            )
        };
        let id = input["runIds"][0].as_str().ok_or_else(error)?;
        let who = input["reviewer"]
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 100 && !s.contains(['\n', '\r']))
            .ok_or_else(error)?;
        let run = self.research_run(project, id).await?;
        let checked = &run["analysisCheck"];
        let version = run["versionId"].as_str().ok_or_else(error)?;
        let hash = run["samplesSha256"].as_str().ok_or_else(error)?;
        if run["status"] != "completed"
            || run["archived"] == true
            || checked["mean"].as_f64().is_none()
            || input["expectedSeal"] != hash
            || input["by"] == "assistant"
        {
            return Err(error());
        }
        let dir = self.records_folder(project).await?.join("runs").join(id);
        if sha256_hex(
            &bytes(&dir.join("samples.jsonl"), 32 * 1024 * 1024)
                .await
                .ok_or_else(error)?,
        ) != hash
        {
            return Err(error());
        }
        let text = format!(
            "Reviewed estimate · {who} · {version} · {id} · {} mean {} · quantiles {} = {} · original {} · {}",
            checked["spec"]["score"],
            checked["mean"],
            checked["spec"]["quantiles"],
            checked["ci"],
            checked["reported"],
            input["text"].as_str().unwrap_or_default()
        );
        Ok(
            json!({"text":text,"kind":"conclusion","by":"person","runIds":[id],"analysisReview":{"reviewer":who,"versionId":version,"seal":hash,"result":checked}}),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn matches_python_choices_and_flags_a_wrong_upper_cut() {
        assert_eq!(Sampler::new(42).draw(), 0.6394267984578837);
        let mut r = Sampler::new(20261220);
        let mut data = String::new();
        for i in 0..200 {
            let mut a = 0.;
            let mut b = 0.;
            for j in 0..32 {
                let x = r.draw();
                a += x * x / 32.;
                b += ((j as f64 + x) / 32.).powi(2) / 32.;
            }
            let delta = (a - 1. / 3.).powi(2) - (b - 1. / 3.).powi(2);
            data += &format!(
                "{}\n",
                json!({"sampleId":i.to_string(),"scores":{"delta":delta}})
            );
        }
        let plan = json!({"unit":"pair","score":"delta","count":200,"seed":20261221,"quantiles":[0.025,0.975],"resamples":10000,"method":"paired-mean-python-choices"});
        let value = calculate(
            &plan,
            data.as_bytes(),
            &json!({"delta":0.002921575997426706,"ci":[0.002432945881909383,0.003373369886763971]}),
        )
        .unwrap();
        assert_eq!(value["state"], "mismatch");
        assert!((value["ci"][1].as_f64().unwrap() - 0.003476262428115312).abs() < 1e-14);
        assert!(calculate(&plan, b"", &Value::Null).is_none());
    }
}
