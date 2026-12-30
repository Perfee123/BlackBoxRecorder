use anyhow::{Context, Result, ensure};
use cap_fs_ext::{DirExt, FollowSymlinks, MetadataExt, OpenOptionsFollowExt};
use cap_std::fs::{Dir, OpenOptions};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Read,
    path::{Path, PathBuf},
};

pub const FILE_LIMIT: u64 = 16 * 1024 * 1024;
const ENTRY_LIMIT: usize = 50000;
pub const DEFAULT_EXCLUDES: &[&str] = &[
    ".bbr-stage-*",
    ".git",
    ".svn",
    ".hg",
    "node_modules",
    "target",
    "build",
    "dist",
    "out",
    ".next",
    "bin",
    "obj",
    ".venv",
    "venv",
    "__pycache__",
    ".cache",
    ".cargo",
    ".gradle",
    ".nuget",
    ".pnpm-store",
    ".aws",
    ".azure",
    ".ssh",
    ".gnupg",
    ".kube",
    ".docker",
    ".codex",
    ".claude",
    ".agents",
    ".cursor",
    ".windsurf",
    ".git-credentials",
    ".envrc",
    "*.env",
    "mcp_config.json",
    "mcp.json",
    ".pytest_cache",
    ".mypy_cache",
    ".ruff_cache",
    "coverage",
    ".tox",
    ".venv-*",
    ".yarn",
    "vendor",
    "*.egg-info",
    "*.pyc",
    "*.p8",
    "*.ppk",
    "id_ecdsa*",
    "id_dsa*",
    "*credentials.json",
    "auth.json",
    "token.json",
    ".env",
    ".env.*",
    ".npmrc",
    ".pypirc",
    ".netrc",
    "_netrc",
    "credentials",
    "credentials.*",
    "secrets",
    "secrets.*",
    "id_rsa*",
    "id_ed25519*",
    "*.pem",
    "*.key",
    "*.pfx",
    "*.p12",
    "*.kdbx",
    "*.keystore",
];

#[derive(Clone, Default)]
pub struct Policy {
    extra: Vec<String>,
}
impl Policy {
    pub fn new(extra: Vec<String>) -> Result<Self> {
        ensure!(
            extra.len() <= 128
                && extra.iter().all(|s| !s.is_empty()
                    && s.len() <= 255
                    && !s.contains(['/', '\\', '\0', '[', ']', '?'])
                    && s.matches('*').count() <= 1),
            "exclusions must be single path components with at most one '*' wildcard"
        );
        Ok(Self {
            extra: extra.into_iter().map(|s| s.to_lowercase()).collect(),
        })
    }
    pub fn patterns(&self) -> impl Iterator<Item = &str> {
        DEFAULT_EXCLUDES
            .iter()
            .copied()
            .chain(self.extra.iter().map(String::as_str))
    }
    pub fn excluded(&self, name: &str) -> bool {
        let lower = name.to_lowercase();
        self.patterns().any(|p| match p.split_once('*') {
            Some((a, b)) => {
                lower.len() >= a.len() + b.len() && lower.starts_with(a) && lower.ends_with(b)
            }
            None => lower == p,
        })
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Fingerprint {
    #[serde(skip)]
    pub(crate) identity: (u64, u64),
    pub hash: String,
    pub size: u64,
}
#[derive(Default)]
pub struct Scan {
    pub files: BTreeMap<String, Fingerprint>,
    pub contents: BTreeMap<String, Vec<u8>>,
    pub issues: BTreeMap<String, String>,
    pub dirs: BTreeSet<PathBuf>,
    entries: usize,
    retained: usize,
}
impl Scan {
    pub fn uncertain(&self, path: &str) -> bool {
        Path::new(path).ancestors().any(|p| {
            self.issues
                .contains_key(&p.to_string_lossy().replace('\\', "/"))
        })
    }
}

pub fn anchor(root: &Path) -> Result<Dir> {
    ensure!(
        dunce::canonicalize(root)? == root,
        "the project root now resolves to another directory"
    );
    Ok(Dir::open_ambient_dir(root, cap_std::ambient_authority())?)
}

pub(crate) fn identity(dir: &Dir) -> Result<String> {
    let meta = dir.dir_metadata()?;
    Ok(format!("{}:{}", meta.dev(), meta.ino()))
}

pub(crate) fn check_anchor(root: &Path, dir: &Dir) -> Result<()> {
    ensure!(
        identity(&anchor(root)?)? == identity(dir)?,
        "the selected project directory has been replaced"
    );
    Ok(())
}
pub fn scan(root: &Dir, policy: &Policy, snapshot_budget: Option<usize>) -> Result<Scan> {
    let mut result = Scan::default();
    // One scratch buffer per scan. Retain both no-follow opens and all identity checks.
    let mut buffer = vec![0; 32768];
    walk(
        root,
        Path::new(""),
        policy,
        snapshot_budget,
        &mut result,
        &mut buffer,
    )?;
    Ok(result)
}

fn walk(
    dir: &Dir,
    rel: &Path,
    policy: &Policy,
    budget: Option<usize>,
    result: &mut Scan,
    buffer: &mut [u8],
) -> Result<()> {
    result.dirs.insert(rel.to_owned());
    let key = |p: &Path| p.to_string_lossy().replace('\\', "/");
    let entries = match dir.entries() {
        Ok(list) => list,
        Err(e) => {
            result.issues.insert(key(rel), e.kind().to_string());
            return Ok(());
        }
    };
    for item in entries {
        let entry = match item {
            Ok(e) => e,
            Err(e) => {
                result.issues.insert(key(rel), e.kind().to_string());
                continue;
            }
        };
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            result
                .issues
                .insert(key(rel), "non-UTF-8 entry omitted".into());
            continue;
        };
        if policy.excluded(name) {
            continue;
        }
        result.entries += 1;
        ensure!(
            result.entries <= ENTRY_LIMIT,
            "project exceeds the 50000-entry scan limit; add exclusions"
        );
        let path = rel.join(name);
        let path_key = key(&path);
        let meta = match dir.symlink_metadata(name) {
            Ok(m) => m,
            Err(e) => {
                result.issues.insert(path_key, e.kind().to_string());
                continue;
            }
        };
        #[cfg(windows)]
        {
            use cap_std::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                result
                    .issues
                    .insert(path_key, "reparse point omitted".into());
                continue;
            }
        }
        if meta.is_symlink() {
            result.issues.insert(path_key, "symlink omitted".into());
            continue;
        }
        if meta.is_dir() {
            ensure!(
                path.components().count() <= 128,
                "project exceeds the directory depth limit"
            );
            match dir.open_dir_nofollow(name) {
                Ok(child) => walk(&child, &path, policy, budget, result, buffer)?,
                Err(e) => {
                    result.issues.insert(path_key, e.kind().to_string());
                }
            }
        } else if meta.is_file() {
            match read_file(dir, name, budget.is_some(), buffer) {
                Ok((fingerprint, bytes)) => {
                    if let Some(bytes) = bytes {
                        result.retained += bytes.len();
                        ensure!(
                            result.retained <= budget.unwrap_or_default(),
                            "snapshot exceeds capture budget; add exclusions or raise --capture-mib"
                        );
                        result
                            .contents
                            .entry(fingerprint.hash.clone())
                            .or_insert(bytes);
                    }
                    result.files.insert(path_key, fingerprint);
                }
                Err(e) => {
                    result.issues.insert(path_key, e.to_string());
                }
            }
        }
    }
    Ok(())
}

fn read_file(
    dir: &Dir,
    name: &str,
    snapshot: bool,
    buf: &mut [u8],
) -> Result<(Fingerprint, Option<Vec<u8>>)> {
    let mut opts = OpenOptions::new();
    opts.read(true).follow(FollowSymlinks::No);
    let mut file = dir
        .open_with(name, &opts)
        .context("file could not be opened")?;
    let before = file.metadata()?;
    ensure!(before.nlink() == 1, "multiply linked file omitted");
    ensure!(
        before.is_file() && before.len() <= FILE_LIMIT,
        "non-regular file or above 16 MiB"
    );
    let mut hasher = blake3::Hasher::new();
    let mut bytes = snapshot.then(Vec::new);
    let mut size = 0;
    loop {
        let n = file.read(buf)?;
        if n == 0 {
            break;
        }
        size += n as u64;
        ensure!(size <= FILE_LIMIT, "file grew above 16 MiB");
        hasher.update(&buf[..n]);
        if let Some(contents) = &mut bytes {
            contents.extend_from_slice(&buf[..n]);
        }
    }
    let after = dir
        .open_with(name, &opts)
        .context("file disappeared during capture")?
        .metadata()?;
    ensure!(
        after.is_file()
            && before.dev() == after.dev()
            && before.ino() == after.ino()
            && size == before.len()
            && size == after.len()
            && before.modified()? == after.modified()?
            && before.created().ok() == after.created().ok(),
        "file changed during capture"
    );
    Ok((
        Fingerprint {
            identity: (before.dev(), before.ino()),
            hash: hasher.finalize().to_hex().to_string(),
            size,
        },
        bytes,
    ))
}
