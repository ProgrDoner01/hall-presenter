use serde_json::{json, Value};
use std::{fs, io::Write, path::Path};

pub fn defaults() -> Value {
    json!({"items": [], "settings": {
      "theme":"dark","textSize":100,"language":"en","monitor":-1,"background":"#000000",
      "keepAwake":true,"logo":"","quality":2560,"converter":"auto","soundDevice":"",
      "startingVolume":70,
      "defaults":{"fit":"contain","transition":"fade","advance":0,"end":"hold"},
      "shortcuts":{"next":["ArrowRight","PageDown","Space"],"back":["ArrowLeft","PageUp"],"show":["Enter"],"black":["KeyB","Period"],"logo":["KeyL"],"freeze":["KeyF"]},
      "lockPin":""
    }, "live":{"itemId":null,"page":0,"mode":"black","frozen":false,"volume":70,"timerEnd":null,"timerVisible":false}})
}
pub fn load(dir: &Path) -> Value {
    for name in ["session.json", "session.backup.json"] {
        if let Ok(bytes) = fs::read(dir.join(name)) {
            if let Ok(value) = serde_json::from_slice::<Value>(&bytes) {
                if validate(&value).is_ok() {
                    return value;
                }
            }
        }
    }
    defaults()
}
pub fn validate(v: &Value) -> Result<(), String> {
    if !v.get("items").is_some_and(Value::is_array)
        || !v.get("settings").is_some_and(Value::is_object)
        || !v.get("live").is_some_and(Value::is_object)
    {
        return Err("Not a Hall Presenter playlist.".into());
    }
    if v["items"].as_array().unwrap().len() > 10000 {
        return Err("Playlist is too large.".into());
    }
    for item in v["items"].as_array().unwrap() {
        if !item["id"].is_string() || !item["path"].is_string() || !item["pages"].is_array() {
            return Err("A playlist item is incomplete.".into());
        }
    }
    Ok(())
}
pub fn save(dir: &Path, v: &Value) -> Result<(), String> {
    validate(v)?;
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let next = dir.join("session.next.json");
    let mut file = fs::File::create(&next).map_err(|e| e.to_string())?;
    file.write_all(&serde_json::to_vec(v).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    // Windows FlushFileBuffers requires this writable handle. Keep one handle from
    // writing through flushing, then close it before replacement.
    file.sync_all().map_err(|e| e.to_string())?;
    drop(file);
    let current = dir.join("session.json");
    if current.is_file() {
        let _ = fs::copy(&current, dir.join("session.backup.json"));
    }
    fs::rename(next, current).map_err(|e| e.to_string())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn saves_and_recovers_corrupt_session() {
        let t = tempfile::tempdir().unwrap();
        let mut v = defaults();
        v["live"]["page"] = json!(6);
        save(t.path(), &v).unwrap();
        save(t.path(), &v).unwrap();
        fs::write(t.path().join("session.json"), b"interrupted").unwrap();
        assert_eq!(load(t.path())["live"]["page"], 6);
    }
    #[test]
    fn malformed_import_rejected() {
        assert!(validate(&json!({"items":[],"settings":[],"live":{}})).is_err());
        assert!(validate(&json!({"items":[{}],"settings":{},"live":{}})).is_err());
    }
}
