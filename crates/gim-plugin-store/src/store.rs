use std::path::Path;
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension, Row, Transaction, TransactionBehavior};
use serde::Serialize;

use crate::{PackageInfo, Result, StoreError::Invalid, VerifiedPackage};

const SCHEMA: &str = "
CREATE TABLE IF NOT EXISTS releases (
    sha TEXT PRIMARY KEY, plugin TEXT NOT NULL, version TEXT NOT NULL, publisher TEXT NOT NULL,
    signer BLOB NOT NULL, name TEXT NOT NULL, manifest TEXT NOT NULL, entry TEXT NOT NULL,
    UNIQUE(plugin, version)
);
CREATE TABLE IF NOT EXISTS files (
    sha TEXT NOT NULL REFERENCES releases(sha) ON DELETE CASCADE,
    path TEXT NOT NULL, content BLOB NOT NULL, PRIMARY KEY(sha, path)
);
CREATE TABLE IF NOT EXISTS installs (
    plugin TEXT PRIMARY KEY, instance TEXT UNIQUE NOT NULL, revision INTEGER NOT NULL,
    active TEXT NOT NULL REFERENCES releases(sha), previous TEXT REFERENCES releases(sha),
    enabled INTEGER NOT NULL CHECK(enabled IN(0,1))
);
PRAGMA user_version=1;";

const SELECT: &str = "
SELECT i.instance,i.revision,i.enabled,i.previous IS NOT NULL,
       r.plugin,r.name,r.version,r.publisher,r.sha,r.manifest
FROM installs i JOIN releases r ON r.sha=i.active";

/// Revision changes on every activation transition, including rollback to identical bytes.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledPlugin {
    pub installation_id: String,
    pub revision: i64,
    pub enabled: bool,
    pub can_rollback: bool,
    pub package: PackageInfo,
}

pub struct PluginStore {
    pub(crate) db: Connection,
}

fn record(row: &Row<'_>) -> rusqlite::Result<InstalledPlugin> {
    let manifest: String = row.get(9)?;
    let manifest = serde_json::from_str(&manifest).map_err(|err| {
        rusqlite::Error::FromSqlConversionFailure(9, rusqlite::types::Type::Text, Box::new(err))
    })?;
    Ok(InstalledPlugin {
        installation_id: row.get(0)?,
        revision: row.get(1)?,
        enabled: row.get(2)?,
        can_rollback: row.get(3)?,
        package: PackageInfo {
            plugin_id: row.get(4)?,
            name: row.get(5)?,
            version: row.get(6)?,
            publisher: row.get(7)?,
            package_sha256: row.get(8)?,
            manifest,
        },
    })
}

pub(crate) fn get(db: &Connection, plugin_id: &str) -> Result<Option<InstalledPlugin>> {
    Ok(db
        .query_row(&format!("{SELECT} WHERE i.plugin=?"), [plugin_id], record)
        .optional()?)
}

fn prune(tx: &Transaction<'_>, plugin_id: &str) -> Result<()> {
    tx.execute(
        "DELETE FROM releases WHERE plugin=? AND NOT EXISTS (
        SELECT 1 FROM installs WHERE active=releases.sha OR previous=releases.sha)",
        [plugin_id],
    )?;
    Ok(())
}

fn insert_release(tx: &Transaction<'_>, package: VerifiedPackage) -> Result<()> {
    let p = package.info;
    let existing: Option<String> = tx
        .query_row(
            "SELECT sha FROM releases WHERE plugin=? AND version=?",
            params![p.plugin_id, p.version],
            |row| row.get(0),
        )
        .optional()?;
    if let Some(sha) = existing {
        return if sha == p.package_sha256 {
            Ok(())
        } else {
            Err(Invalid(
                "Version already identifies different package bytes",
            ))
        };
    }
    tx.execute(
        "INSERT INTO releases(sha,plugin,version,publisher,signer,name,manifest,entry)
        VALUES(?,?,?,?,?,?,?,?)",
        params![
            p.package_sha256,
            p.plugin_id,
            p.version,
            p.publisher,
            package.signing_key,
            p.name,
            serde_json::to_string(&p.manifest)?,
            package.entry
        ],
    )?;
    let mut stmt = tx.prepare("INSERT INTO files(sha,path,content) VALUES(?,?,?)")?;
    for (path, bytes) in package.files {
        stmt.execute(params![p.package_sha256, path, bytes])?;
    }
    Ok(())
}

impl PluginStore {
    /// The platform supplies a dedicated database path in its private application directory.
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let mut db = Connection::open(path)?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.execute_batch("PRAGMA foreign_keys=ON;")?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let version: u32 = tx.query_row("PRAGMA user_version", [], |row| row.get(0))?;
        match version {
            0 => tx.execute_batch(SCHEMA)?,
            1 => (),
            _ => return Err(Invalid("Incompatible plugin store schema")),
        }
        tx.execute_batch(crate::settings::SCHEMA)?;
        tx.commit()?;
        Ok(Self { db })
    }

    pub fn list(&self) -> Result<Vec<InstalledPlugin>> {
        let mut stmt = self.db.prepare(&format!("{SELECT} ORDER BY i.plugin"))?;
        let result = stmt
            .query_map([], record)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(result)
    }

    pub fn get(&self, plugin_id: &str) -> Result<Option<InstalledPlugin>> {
        get(&self.db, plugin_id)
    }

    pub fn installation(&self, instance: &str) -> Result<Option<InstalledPlugin>> {
        Ok(self
            .db
            .query_row(&format!("{SELECT} WHERE i.instance=?"), [instance], record)
            .optional()?)
    }

    /// A fresh installation starts disabled. Updating retains its settings identity and enabled flag.
    pub fn install(&mut self, package: VerifiedPackage) -> Result<InstalledPlugin> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let id = package.info.plugin_id.clone();
        let sha = package.info.package_sha256.clone();
        let prior: Option<(String,String,Vec<u8>)>=tx.query_row(
            "SELECT r.sha,r.publisher,r.signer FROM installs i JOIN releases r ON r.sha=i.active WHERE i.plugin=?",
            [&id], |row| Ok((row.get(0)?,row.get(1)?,row.get(2)?))).optional()?;
        if let Some((ref active, ref publisher, ref signer)) = prior {
            if publisher != &package.info.publisher || signer.as_slice() != package.signing_key {
                return Err(Invalid("Installed plugin publisher does not match update"));
            }
            if active == &sha {
                return get(&tx, &id)?.ok_or(Invalid("Missing installation"));
            }
        }
        insert_release(&tx, package)?;
        if prior.is_some() {
            tx.execute(
                "UPDATE installs SET previous=active,active=?,revision=revision+1 WHERE plugin=?",
                params![sha, id],
            )?;
        } else {
            tx.execute(
                "INSERT INTO installs(plugin,instance,revision,active,enabled)
                VALUES(?,lower(hex(randomblob(16))),1,?,0)",
                params![id, sha],
            )?;
        }
        prune(&tx, &id)?;
        let result = get(&tx, &id)?.ok_or(Invalid("Missing installation"))?;
        tx.commit()?;
        Ok(result)
    }

    pub fn set_enabled(
        &mut self,
        expected: &InstalledPlugin,
        enabled: bool,
    ) -> Result<InstalledPlugin> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "UPDATE installs SET revision=revision+(enabled!=?1),enabled=?1
            WHERE instance=?2 AND revision=?3 AND plugin=?4",
            params![
                enabled,
                expected.installation_id,
                expected.revision,
                expected.package.plugin_id
            ],
        )?;
        if changed == 0 {
            return Err(Invalid("Stale installation"));
        }
        let result =
            get(&tx, &expected.package.plugin_id)?.ok_or(Invalid("Missing installation"))?;
        tx.commit()?;
        Ok(result)
    }

    pub fn rollback(&mut self, expected: &InstalledPlugin) -> Result<InstalledPlugin> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "UPDATE installs SET active=previous,previous=NULL,revision=revision+1
            WHERE instance=? AND revision=? AND plugin=? AND previous IS NOT NULL",
            params![
                expected.installation_id,
                expected.revision,
                expected.package.plugin_id
            ],
        )?;
        if changed == 0 {
            return Err(Invalid("Stale installation or no rollback version"));
        }
        let id = &expected.package.plugin_id;
        prune(&tx, id)?;
        let result = get(&tx, id)?.ok_or(Invalid("Missing installation"))?;
        tx.commit()?;
        Ok(result)
    }

    pub fn uninstall(&mut self, expected: &InstalledPlugin) -> Result<()> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let changed = tx.execute(
            "DELETE FROM installs WHERE instance=? AND revision=? AND plugin=?",
            params![
                expected.installation_id,
                expected.revision,
                expected.package.plugin_id
            ],
        )?;
        if changed == 0 {
            return Err(Invalid("Stale installation"));
        }
        prune(&tx, &expected.package.plugin_id)?;
        tx.commit()?;
        Ok(())
    }

    pub fn read_entry(&self, expected: &InstalledPlugin) -> Result<Vec<u8>> {
        self.read(expected, None)
    }

    pub fn read_asset(&self, expected: &InstalledPlugin, path: &str) -> Result<Vec<u8>> {
        self.read(expected, Some(path))
    }

    fn read(&self, expected: &InstalledPlugin, resource: Option<&str>) -> Result<Vec<u8>> {
        let bytes=self.db.query_row("SELECT f.content FROM installs i JOIN releases r ON r.sha=i.active
            JOIN files f ON f.sha=r.sha WHERE i.instance=?1 AND i.revision=?2 AND i.enabled=1 AND i.plugin=?4 AND
            ((?3 IS NULL AND f.path=r.entry) OR (?3 IS NOT NULL AND f.path=?3 AND f.path!=r.entry
              AND EXISTS(SELECT 1 FROM json_each(r.manifest,'$.capabilities') WHERE value='resources')))",
            params![expected.installation_id,expected.revision,resource,expected.package.plugin_id],|row| row.get(0)).optional()?;
        bytes.ok_or(Invalid("Inactive installation or undeclared resource"))
    }
}
