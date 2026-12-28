//! Metadata is the default. Snapshot bytes require an explicit list of paths.
//! Never unpack an archive into a project. Only validated blobs enter the store.
use crate::{contract::Contract, guardian, store::Store};
use crate::{files, recovery, session, storage, store};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs::File,
    io::{Read, Write},
    path::Path,
};
const MAX: usize = 8 << 20;
const FORMAT: &str = "blackbox-recovery";
fn array(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}

pub async fn export(store: &Store, sid: &str, path: &Path) -> Result<Value> {
    export_selected(store, sid, path, &Options::default()).await
}
#[derive(Debug, Serialize, Deserialize)]
pub struct Options {
    pub point: Option<String>,
    pub paths: Vec<String>,
    pub max_mib: u32,
    pub encrypt: bool,
}
impl Default for Options {
    fn default() -> Self {
        Self {
            point: None,
            paths: vec![],
            max_mib: 8,
            encrypt: false,
        }
    }
}
const PORTABLE: &[u8] = b"BBR-PORTABLE-GCM1\0";
const MAGIC: &[u8] = b"BBR-DPAPI-1\0";
fn limit(mib: u32) -> Result<usize> {
    ensure!((1..=64).contains(&mib), "capsule budget must be 1..64 MiB");
    Ok((mib as usize) << 20)
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    path: String,
    hash: String,
    bytes: u64,
    data: String,
}
#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Archive {
    format: String,
    version: u32,
    point: String,
    evidence: Value,
    files: Vec<Entry>,
    digest: String,
}
impl Archive {
    fn checksum(&self) -> Result<String> {
        Ok(blake3::hash(&serde_json::to_vec(&(
            &self.format,
            self.version,
            &self.point,
            &self.evidence,
            &self.files,
        ))?)
        .to_hex()
        .to_string())
    }
}
pub async fn export_selected(
    store: &Store,
    sid: &str,
    path: &Path,
    opts: &Options,
) -> Result<Value> {
    export_keyed(store, sid, path, opts, None).await
}
pub async fn export_keyed(
    store: &Store,
    sid: &str,
    path: &Path,
    opts: &Options,
    key: Option<&[u8; 32]>,
) -> Result<Value> {
    ensure!(
        !(key.is_some() && opts.encrypt),
        "choose either local or portable protection"
    );
    let max = limit(opts.max_mib)?;
    ensure!(
        opts.point.is_some() == !opts.paths.is_empty() && opts.paths.len() <= 64,
        "pair --snapshot with 1..64 explicit --path selections"
    );
    let r = guardian::report(store, sid, &Contract::default(), false).await?;
    let mut aliases = BTreeMap::new();
    let mut alias = |v: &Value| {
        let key = v.as_str()?;
        let n = aliases.len() + 1;
        Some(*aliases.entry(key.to_string()).or_insert(n))
    };
    let changes:Vec<_>=array(&r["files"]).iter().map(|v|json!({"event":v["event"],"file":alias(&v["path"]),"change":v["change"],"at_ms":v["at_ms"]})).collect();
    let checks:Vec<_>=array(&r["independent_verification"]).iter().enumerate().map(|(i,v)|{
        let runs:Vec<_>=array(&v["runs"]).iter().map(|x|json!({"event":x["event"],"status":x["status"],"exit_code":x["exit_code"],"at_ms":x["at_ms"]})).collect();
        json!({"check":i+1,"runs":runs})
    }).collect();
    let violations:Vec<_>=array(&r["prior_violations"]).iter().map(|v|{
        let f=&v["finding"]["violation"];
        json!({"event":v["event"],"recorded_ms":v["recorded_ms"],"code":f["code"],"severity":f["severity"],"file":alias(&f["evidence"]["path"])})
    }).collect();
    let data = json!({"format":FORMAT,"version":1,"session_id":sid,"started_ms":r["started_ms"],"ended_ms":r["ended_ms"],"status":r["status"],
    "through_event":r["through_event"],"alerts":r["possible_loops"],"changes":changes,"verification":checks,"violations":violations,"errors":r["errors"],
    "checkpoints":r["checkpoints"],"instructions":[
        "This is an evidence index. Use the original private recording store for recovery.",
        "Map numeric file and check aliases using the referenced events with bbr events list SESSION.",
        "Use bbr recover list SESSION and bbr checkpoint inspect POINT to select stored content.",
        "Review bbr recover preview POINT PATH --show before bbr recover apply POINT PATH --token TOKEN --confirm."
    ]});
    let mut bytes = if let Some(point) = &opts.point {
        let mut archive = Archive {
            format: FORMAT.into(),
            version: 2,
            point: point.clone(),
            evidence: data,
            files: vec![],
            digest: String::new(),
        };
        let mut keys = std::collections::BTreeSet::new();
        let mut used = 0;
        for path in &opts.paths {
            recovery::validate_path(path, &files::Policy::default())?;
            ensure!(keys.insert(path.to_lowercase()), "duplicate capsule path");
            let (owner, hash, content) = recovery::content(store, point, path).await?;
            ensure!(owner == sid, "selected content belongs to another session");
            used += content.len().div_ceil(3) * 4;
            ensure!(used <= max, "capsule exceeds budget");
            archive.files.push(Entry {
                path: path.clone(),
                bytes: content.len() as u64,
                hash,
                data: STANDARD.encode(content),
            });
        }
        archive.digest = archive.checksum()?;
        serde_json::to_vec(&archive)?
    } else {
        let index = serde_json::to_vec_pretty(&data)?;
        ensure!(index.len() <= MAX, "metadata index exceeds 8 MiB");
        index
    };
    ensure!(bytes.len() <= max, "capsule exceeds budget");
    structure_budget(&bytes)?;
    if let Some(key) = key {
        bytes = [PORTABLE, &storage::crypt(key, PORTABLE, &bytes, true)?].concat();
        ensure!(bytes.len() <= max, "encrypted capsule exceeds budget");
    } else if opts.encrypt {
        let sealed = storage::transform(&bytes, true)?;
        bytes = [MAGIC, &sealed].concat();
        ensure!(bytes.len() <= max, "encrypted capsule exceeds budget");
    }
    let root = store.session(sid).await?;
    let dest = std::path::absolute(path)?;
    let parent = dunce::canonicalize(dest.parent().context("choose a capsule destination")?)?;
    ensure!(
        !parent.starts_with(Path::new(root["root"].as_str().context("missing root")?)),
        "export outside the recorded project"
    );
    let mut out = File::create_new(path).context("choose a new capsule filename")?;
    out.write_all(&bytes)?;
    out.sync_all()?;
    Ok(
        json!({"path":path,"version":if opts.point.is_some(){2}else{1},"encrypted":opts.encrypt || key.is_some(),"bytes":bytes.len()}),
    )
}
fn evidence(v: &Value) -> Result<()> {
    ensure!(
        v.as_object().is_some_and(|o| o.keys().all(|k| matches!(
            k.as_str(),
            "format"
                | "version"
                | "session_id"
                | "started_ms"
                | "ended_ms"
                | "status"
                | "through_event"
                | "alerts"
                | "changes"
                | "verification"
                | "violations"
                | "errors"
                | "checkpoints"
                | "instructions"
        ))),
        "unknown evidence field"
    );
    ensure!(
        v["format"] == FORMAT
            && v["version"] == 1
            && v["session_id"].is_string()
            && [
                "changes",
                "verification",
                "errors",
                "violations",
                "checkpoints",
                "instructions"
            ]
            .iter()
            .all(|k| v[k].is_array()),
        "invalid evidence index"
    );
    Ok(())
}
// Bound the number of allocations in untrusted evidence before building a Value.
// Syntax and depth are checked independently by serde_json.
fn structure_budget(bytes: &[u8]) -> Result<()> {
    let mut count = 0;
    let (mut quoted, mut escape) = (false, false);
    for &b in bytes {
        if escape {
            escape = false;
        } else if quoted && b == b'\\' {
            escape = true;
        } else if b == b'"' {
            quoted = !quoted;
        } else if !quoted && matches!(b, b'{' | b'[' | b',') {
            count += 1;
            ensure!(count <= 500_000, "capsule structure exceeds budget");
        }
    }
    Ok(())
}
fn load(path: &Path, max_mib: u32, key: Option<&[u8; 32]>) -> Result<(Value, Vec<Entry>)> {
    let max = limit(max_mib)?;
    let mut raw = vec![];
    let input = File::open(path)?;
    ensure!(input.metadata()?.is_file(), "select a regular capsule file");
    input.take(max as u64 + 1).read_to_end(&mut raw)?;
    ensure!(raw.len() <= max, "capsule exceeds budget");
    let token = blake3::hash(&raw).to_hex().to_string();
    let portable = raw.starts_with(PORTABLE);
    ensure!(
        portable == key.is_some(),
        "portable capsules require --portable and a key on stdin. Omit it for other formats"
    );
    let encrypted = portable || raw.starts_with(MAGIC);
    let bytes = if let Some(key) = key {
        storage::crypt(key, PORTABLE, &raw[PORTABLE.len()..], false)?
    } else if encrypted {
        storage::transform(&raw[MAGIC.len()..], false)?
    } else {
        raw
    };
    ensure!(bytes.len() <= max, "decoded capsule exceeds budget");
    structure_budget(&bytes)?;
    // First decode only the version. Typed deserialization rejects duplicate
    // fields and does not expand arbitrary byte arrays into individual Values.
    #[derive(Deserialize)]
    struct Version {
        version: u32,
    }
    let version: Version = serde_json::from_slice(&bytes)?;
    if version.version == 1 {
        ensure!(bytes.len() <= MAX, "metadata index exceeds 8 MiB");
        let mut data: Value = serde_json::from_slice(&bytes)?;
        evidence(&data)?;
        data["encrypted"] = json!(encrypted);
        return Ok((data, vec![]));
    }
    ensure!(version.version == 2, "unknown capsule version");
    let a: Archive = serde_json::from_slice(&bytes)?;
    ensure!(
        a.format == FORMAT
            && a.files.len() <= 64
            && !a.files.is_empty()
            && uuid::Uuid::parse_str(&a.point).is_ok(),
        "invalid capsule header"
    );
    evidence(&a.evidence)?;
    let mut names = std::collections::BTreeSet::new();
    let mut items = vec![];
    for entry in &a.files {
        recovery::validate_path(&entry.path, &files::Policy::default())?;
        ensure!(
            names.insert(entry.path.to_lowercase()),
            "duplicate capsule path"
        );
        ensure!(
            entry.bytes <= files::FILE_LIMIT
                && entry.data.len() == (entry.bytes as usize).div_ceil(3) * 4,
            "invalid file length"
        );
        let data = STANDARD.decode(&entry.data)?;
        ensure!(
            data.len() as u64 == entry.bytes && blake3::hash(&data).to_hex().as_str() == entry.hash,
            "capsule file integrity failure"
        );
        items.push(json!({"path":entry.path,"bytes":entry.bytes,"hash":entry.hash}));
    }
    for name in &names {
        for p in Path::new(name).ancestors().skip(1) {
            ensure!(
                !names.contains(p.to_string_lossy().as_ref()),
                "file and directory collide"
            )
        }
    }
    ensure!(a.digest == a.checksum()?, "capsule integrity failure");
    Ok((
        json!({"version":2,"format":FORMAT,"encrypted":encrypted,"token":token,"point":a.point,"files":items,"evidence":a.evidence}),
        a.files,
    ))
}
pub fn inspect(path: &Path) -> Result<Value> {
    inspect_with_limit(path, 8)
}
pub fn inspect_with_limit(path: &Path, mib: u32) -> Result<Value> {
    inspect_keyed(path, mib, None)
}
pub fn inspect_keyed(path: &Path, mib: u32, key: Option<&[u8; 32]>) -> Result<Value> {
    Ok(load(path, mib, key)?.0)
}

pub async fn import(
    store: &Store,
    sid: &str,
    path: &Path,
    mib: u32,
    token: &str,
    confirm: bool,
) -> Result<Value> {
    import_keyed(store, sid, path, mib, token, confirm, None).await
}
pub async fn import_keyed(
    store: &Store,
    sid: &str,
    path: &Path,
    mib: u32,
    token: &str,
    confirm: bool,
    key: Option<&[u8; 32]>,
) -> Result<Value> {
    ensure!(confirm, "inspect the capsule before confirming import");
    let (v, entries) = load(path, mib, key)?;
    ensure!(
        !entries.is_empty() && v["token"] == token,
        "review a self-contained capsule and supply its current token"
    );
    let (root, policy, dir) = session::project(store, sid).await?;
    ensure!(
        store.session(sid).await?["root_identity"] == files::identity(&dir)?,
        "record a session with directory identity"
    );
    store::separate(&root, &store.dir)?;
    let mut tx = store.db.begin_with("BEGIN IMMEDIATE").await?;
    let mut points = vec![];
    for entry in entries {
        recovery::validate_path(&entry.path, &policy)?;
        let bytes = STANDARD.decode(&entry.data)?;
        storage::put(&mut tx, &entry.hash, &bytes).await?;
        let id = store::id();
        sqlx::query("INSERT INTO recovery_points VALUES(?,?,?,?,?)")
            .bind(&id)
            .bind(sid)
            .bind(&entry.path)
            .bind(&entry.hash)
            .bind(store::now())
            .execute(&mut *tx)
            .await?;
        points.push(json!({"point":id,"path":entry.path}));
    }
    let used: i64 = sqlx::query_scalar("SELECT coalesce(sum(length(data)),0) FROM blobs")
        .fetch_one(&mut *tx)
        .await?;
    ensure!(used <= 256 << 20, "import exceeds blob budget");
    files::check_anchor(&root, &dir)?;
    store::event(
        &mut tx,
        sid,
        "capsule",
        "capsule.imported",
        None,
        json!({"files":points.len(),"digest":token}),
    )
    .await?;
    tx.commit().await?;
    Ok(json!({"imported":points,"restored":false}))
}
