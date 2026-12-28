use std::process::Command;

#[test]
fn human_and_machine_surfaces_outside_workspace() {
    let tmp = tempfile::tempdir().unwrap();
    let data = tmp.path().join("records");
    let run = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_bbr"))
            .current_dir(tmp.path())
            .env("NO_COLOR", "1")
            .env("COLUMNS", "40")
            .arg("--data-dir")
            .arg(&data)
            .args(args)
            .output()
            .unwrap()
    };
    let human = run(&["storage", "usage"]);
    assert!(
        human.status.success(),
        "{}",
        String::from_utf8_lossy(&human.stderr)
    );
    let text = String::from_utf8(human.stdout).unwrap();
    assert!(text.contains("Storage overview") && text.contains("Protected fields"));
    assert!(!text.contains("DPAPI"));
    let doctor = run(&["doctor"]);
    assert!(doctor.status.success());
    assert!(String::from_utf8(doctor.stdout).unwrap().contains("DPAPI"));
    assert!(!text.contains('\x1b') && text.lines().all(|s| s.len() <= 40));
    let empty = run(&["session", "list"]);
    assert!(String::from_utf8_lossy(&empty.stdout).contains("No records"));
    let json = run(&["storage", "usage", "--json"]);
    assert_eq!(
        serde_json::from_slice::<serde_json::Value>(&json.stdout).unwrap()["protection"],
        "dpapi"
    );
    let err = run(&["session", "inspect", "missing"]);
    assert!(!err.status.success() && err.stdout.is_empty() && !err.stderr.is_empty());
    let err = run(&["init", "--plaintext"]);
    assert!(!err.status.success());
}

#[tokio::test]
async fn event_lines_preserve_long_paths_without_terminal_escapes() -> anyhow::Result<()> {
    use blackbox_core::{session::Recorder, store::Store};
    let tmp = tempfile::tempdir()?;
    let root = tmp.path().join("project");
    std::fs::create_dir(&root)?;
    let store = Store::open(&tmp.path().join("db"), Some(&root)).await?;
    let rec = Recorder::start(store.clone(), &root, None, vec![]).await?;
    let path = format!("{}\x1b[31mend", "a/".repeat(80));
    store
        .record(
            &rec.id,
            "filesystem",
            "file.modified",
            None,
            serde_json::json!({"path":path}),
        )
        .await?;
    for jsonl in [false, true] {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_bbr"));
        cmd.arg("--data-dir")
            .arg(&store.dir)
            .args(["events", "list", &rec.id])
            .env("COLUMNS", "40");
        if jsonl {
            cmd.arg("--jsonl");
        }
        let result = cmd.output()?;
        assert!(result.status.success());
        let output = String::from_utf8(result.stdout)?;
        assert!(!output.contains('\x1b'));
        if jsonl {
            let lines = output
                .lines()
                .map(serde_json::from_str::<serde_json::Value>)
                .collect::<Result<Vec<_>, _>>()?;
            assert_eq!(lines.last().unwrap()["metadata"]["path"], path);
        } else {
            assert!(output.contains("end") && output.lines().all(|s| s.len() <= 40))
        }
    }
    Ok(())
}
