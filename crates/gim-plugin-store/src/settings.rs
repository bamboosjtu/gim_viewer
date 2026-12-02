use crate::{InstalledPlugin, PluginStore, Result, StoreError::Invalid};
use rusqlite::{params, Connection, TransactionBehavior};
use serde::Serialize;
use serde_json::Value;
use std::collections::BTreeMap;

pub(crate) const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS plugin_settings (
 instance TEXT NOT NULL REFERENCES installs(instance) ON DELETE CASCADE,
 scope TEXT NOT NULL, field TEXT NOT NULL, value TEXT, sealed BLOB,
 CHECK ((value IS NULL) != (sealed IS NULL)), PRIMARY KEY (instance,scope,field)
);";

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct PluginSettings {
    pub values: BTreeMap<String, String>,
    pub stored_secrets: Vec<String>,
}

fn scope(sha: Option<&str>) -> Result<&str> {
    match sha {
        None => Ok(""),
        Some(s)
            if s.len() == 64
                && s.bytes()
                    .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()) =>
        {
            Ok(s)
        }
        _ => Err(Invalid("Invalid project source identity")),
    }
}

fn fields(plugin: &InstalledPlugin) -> Result<&Vec<Value>> {
    plugin.package.manifest["settings"]
        .as_array()
        .ok_or(Invalid("Invalid settings declaration"))
}

fn load(db: &Connection, plugin: &InstalledPlugin, sha: &str) -> Result<PluginSettings> {
    let mut stmt = db.prepare(
        "SELECT field,scope,value,sealed IS NOT NULL FROM plugin_settings
        WHERE instance=?1 AND (scope='' OR scope=?2) ORDER BY field",
    )?;
    let mut rows = stmt.query(params![plugin.installation_id, sha])?;
    let mut out = PluginSettings::default();
    let declarations = fields(plugin)?;
    while let Some(r) = rows.next()? {
        let key: String = r.get(0)?;
        let stored_scope: String = r.get(1)?;
        let secret: bool = r.get(3)?;
        if let Some(field) = declarations.iter().find(|f| f["key"] == key) {
            if (field["scope"] == "project") != !stored_scope.is_empty()
                || (field["type"] == "secret") != secret
            {
                continue;
            }
            if secret {
                out.stored_secrets.push(key);
            } else {
                out.values.insert(key, r.get(2)?);
            }
        }
    }
    Ok(out)
}

fn bump(db: &Connection, plugin: &InstalledPlugin) -> Result<()> {
    if db.execute(
        "UPDATE installs SET revision=revision+1 WHERE instance=? AND revision=? AND plugin=?",
        params![
            plugin.installation_id,
            plugin.revision,
            plugin.package.plugin_id
        ],
    )? == 0
    {
        return Err(Invalid("Stale installation"));
    }
    Ok(())
}

fn current(db: &Connection, expected: &InstalledPlugin) -> Result<InstalledPlugin> {
    crate::store::get(db, &expected.package.plugin_id)?
        .filter(|p| {
            p.installation_id == expected.installation_id && p.revision == expected.revision
        })
        .ok_or(Invalid("Stale installation"))
}

fn validate_value(field: &Value, value: &str) -> Result<()> {
    if value.is_empty() {
        return if field["required"] == true {
            Err(Invalid("A required plugin field is empty"))
        } else {
            Ok(())
        };
    }
    let constraints = &field["constraints"];
    if constraints["length"]
        .as_u64()
        .is_some_and(|length| value.encode_utf16().count() as u64 != length)
        || constraints["asciiAlphanumeric"] == true
            && !value.bytes().all(|c| c.is_ascii_alphanumeric())
    {
        return Err(Invalid("Invalid plugin field value"));
    }
    Ok(())
}

fn require_complete(
    plugin: &InstalledPlugin,
    before: &PluginSettings,
    after: &PluginSettings,
    updates: &BTreeMap<String, String>,
) -> Result<()> {
    let declarations = fields(plugin)?;
    let changed_install_id = declarations.iter().any(|f| {
        let key = f["key"].as_str().unwrap_or_default();
        f["scope"] == "installation"
            && f["type"] == "text"
            && updates
                .get(key)
                .is_some_and(|next| before.values.get(key).is_some_and(|old| old != next))
    });
    for field in declarations.iter().filter(|f| f["required"] == true) {
        let key = field["key"].as_str().ok_or(Invalid("Missing field key"))?;
        let edited_scope = declarations.iter().any(|d| {
            d["scope"] == field["scope"]
                && d["key"].as_str().is_some_and(|k| updates.contains_key(k))
        });
        if !edited_scope {
            continue;
        }
        if field["type"] == "secret" {
            if !after.stored_secrets.iter().any(|s| s == key)
                || (changed_install_id
                    && field["scope"] == "installation"
                    && !updates.contains_key(key))
            {
                return Err(Invalid("Enter a credential for the changed connection"));
            }
        } else if !after.values.get(key).is_some_and(|s| !s.is_empty()) {
            return Err(Invalid("A required plugin field is missing"));
        }
    }
    Ok(())
}

impl PluginStore {
    pub fn settings(&self, plugin: &InstalledPlugin, sha: Option<&str>) -> Result<PluginSettings> {
        let tx = self.db.unchecked_transaction()?;
        let current = current(&tx, plugin)?;
        let result = load(&tx, &current, scope(sha)?)?;
        tx.commit()?;
        Ok(result)
    }

    /// Native execution bridge only. Management APIs expose `settings()` instead.
    pub fn runtime_settings(
        &self,
        expected: &InstalledPlugin,
        sha: Option<&str>,
        mut open: impl FnMut(&str, &[u8]) -> Result<String>,
    ) -> Result<BTreeMap<String, String>> {
        let sha = scope(sha)?;
        let tx = self.db.unchecked_transaction()?;
        let plugin = current(&tx, expected)?;
        if !plugin.enabled {
            return Err(Invalid("Inactive installation"));
        }
        let view = load(&tx, &plugin, sha)?;
        let mut values = view.values;
        for field in fields(&plugin)? {
            let key = field["key"].as_str().ok_or(Invalid("Missing field key"))?;
            if view.stored_secrets.iter().any(|s| s == key) {
                let target = if field["scope"] == "project" { sha } else { "" };
                let cipher: Vec<u8> = tx.query_row(
                    "SELECT sealed FROM plugin_settings WHERE instance=? AND scope=? AND field=?",
                    params![plugin.installation_id, target, key],
                    |row| row.get(0),
                )?;
                let value = open(
                    &format!("{}:{target}:{key}", plugin.installation_id),
                    &cipher,
                )?;
                values.insert(key.to_owned(), value);
            }
        }
        tx.commit()?;
        Ok(values)
    }

    /// Platform sealers receive the installation/scope/key binding as authenticated context.
    /// Only the returned ciphertext is written into the database.
    pub fn save_settings(
        &mut self,
        plugin: &InstalledPlugin,
        sha: Option<&str>,
        updates: &BTreeMap<String, String>,
        mut seal: impl FnMut(&str, &str) -> Result<Vec<u8>>,
    ) -> Result<()> {
        let sha = scope(sha)?;
        if updates.is_empty() {
            return Ok(());
        }
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let current = current(&tx, plugin)?;
        let plugin = &current;
        bump(&tx, plugin)?;
        let before = load(&tx, plugin, sha)?;
        for (key, input) in updates {
            let field = fields(plugin)?
                .iter()
                .find(|f| f["key"] == *key)
                .ok_or(Invalid("Unknown plugin setting"))?;
            validate_value(field, input)?;
            let target = if field["scope"] == "project" {
                if sha.is_empty() {
                    return Err(Invalid("Project binding requires a source identity"));
                }
                sha
            } else {
                ""
            };
            let (text, cipher) = if field["type"] == "secret" {
                if input.is_empty() {
                    return Err(Invalid("Omit an unchanged secret"));
                }
                let aad = format!("{}:{target}:{key}", plugin.installation_id);
                (None, Some(seal(&aad, input)?))
            } else {
                (Some(input.as_str()), None)
            };
            tx.execute("INSERT INTO plugin_settings(instance,scope,field,value,sealed) VALUES(?,?,?,?,?)
                ON CONFLICT(instance,scope,field) DO UPDATE SET value=excluded.value,sealed=excluded.sealed",
                params![plugin.installation_id,target,key,text,cipher])?;
        }
        let after = load(&tx, plugin, sha)?;
        require_complete(plugin, &before, &after, updates)?;
        tx.commit()?;
        Ok(())
    }

    pub fn clear_binding(&mut self, plugin: &InstalledPlugin, sha: &str) -> Result<()> {
        let sha = scope(Some(sha))?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        bump(&tx, plugin)?;
        tx.execute(
            "DELETE FROM plugin_settings WHERE instance=? AND scope=?",
            params![plugin.installation_id, sha],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn clear_project_settings(&mut self, sha: &str) -> Result<()> {
        let sha = scope(Some(sha))?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        tx.execute("UPDATE installs SET revision=revision+1 WHERE instance IN (SELECT instance FROM plugin_settings WHERE scope=?)",[sha])?;
        tx.execute("DELETE FROM plugin_settings WHERE scope=?", [sha])?;
        tx.commit()?;
        Ok(())
    }
}
