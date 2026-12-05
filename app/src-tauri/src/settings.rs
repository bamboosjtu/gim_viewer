use gim_native_core::{NativeError, NativeErrorCode};
pub use gim_native_core::{SavedSettings, Settings};
use std::path::Path;

fn decode(bytes: &[u8]) -> Settings {
    if let Ok(saved) = serde_json::from_slice::<SavedSettings>(bytes) {
        return if saved.version == 1 {
            saved.settings
        } else {
            Settings::default()
        };
    }
    Settings::default()
}
pub fn load(root: &Path) -> Settings {
    std::fs::read(root.join("settings.json"))
        .map(|bytes| decode(&bytes))
        .unwrap_or_default()
}
pub fn save(root: &Path, settings: Settings) -> Result<(), NativeError> {
    if settings.tianditu_key.len() > 128
        || !settings
            .tianditu_key
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        || !["imagery", "vector", "terrain", "osm", "canvas"]
            .contains(&settings.base_layer.as_str())
    {
        return Err(NativeError::new(
            NativeErrorCode::InvalidInput,
            "地图设置无效",
        ));
    }
    let saved = SavedSettings {
        version: 1,
        settings,
    };
    let bytes = serde_json::to_vec(&saved)
        .map_err(|error| NativeError::new(NativeErrorCode::Internal, error.to_string()))?;
    std::fs::write(root.join("settings.json"), bytes).map_err(NativeError::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn first_open_uses_osm_and_an_explicit_offline_choice_survives() {
        assert_eq!(Settings::default().base_layer, "osm");
        let saved = SavedSettings {
            version: 1,
            settings: Settings {
                base_layer: "canvas".into(),
                ..Settings::default()
            },
        };
        assert_eq!(
            decode(&serde_json::to_vec(&saved).unwrap()).base_layer,
            "canvas"
        );
    }

    #[test]
    fn explicitly_saved_key_survives_reload_and_can_be_cleared() {
        for key in ["user-configured-key", ""] {
            let bytes = serde_json::to_vec(&SavedSettings {
                version: 1,
                settings: Settings {
                    tianditu_key: key.into(),
                    base_layer: "vector".into(),
                },
            })
            .unwrap();
            let settings = decode(&bytes);
            assert_eq!(settings.tianditu_key, key);
            assert_eq!(settings.base_layer, "vector");
        }
    }
}
