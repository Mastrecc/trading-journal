use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use chrono::Utc;
use rusqlite::backup::Backup;
use rusqlite::Connection;
use serde::Serialize;
use tauri::Manager;
use thiserror::Error;
use uuid::Uuid;
use zip::write::SimpleFileOptions;
use zip::CompressionMethod;

pub const MAX_UPLOAD_BYTES: usize = 10 * 1024 * 1024; // 10 MB

#[derive(Debug, Error)]
pub enum StorageError {
    #[error("Failed to resolve app data directory: {0}")]
    AppDir(String),
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("SQLite backup error: {0}")]
    Sqlite(#[from] rusqlite::Error),
    #[error("ZIP packaging error: {0}")]
    Zip(#[from] zip::result::ZipError),
    #[error("Validation error: {0}")]
    Validation(String),
}

#[derive(Debug, Clone)]
pub struct StoragePaths {
    pub app_data_dir: PathBuf,
    pub db_path: PathBuf,
    pub config_path: PathBuf,
    pub uploads_dir: PathBuf,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedUpload {
    pub file_path: String,
    pub absolute_path: String,
    pub mime_type: String,
    pub size: usize,
}

impl StoragePaths {
    /// Resolves the isolated per-user AppData directory (`%APPDATA%\com.tradingjournal.desktop` on Windows,
    /// `~/Library/Application Support/com.tradingjournal.desktop` on macOS)
    /// and ensures `journal.db` parent, `config.json` parent, and `uploads/YYYY-MM/` exist.
    pub fn init(app: &tauri::AppHandle) -> Result<Self, StorageError> {
        let app_data_dir = app
            .path()
            .app_data_dir()
            .map_err(|e| StorageError::AppDir(e.to_string()))?;

        // Migrate seamlessly from legacy `com.tradingjournal.app` directory if new dir has no DB yet
        if !app_data_dir.join("journal.db").exists() {
            if let Some(parent) = app_data_dir.parent() {
                let legacy_dir = parent.join("com.tradingjournal.app");
                if legacy_dir.join("journal.db").exists() {
                    let _ = copy_dir_if_missing(&legacy_dir, &app_data_dir);
                }
            }
        }

        Self::from_root(app_data_dir)
    }

    pub fn from_root(app_data_dir: PathBuf) -> Result<Self, StorageError> {
        fs::create_dir_all(&app_data_dir)?;
        let uploads_dir = app_data_dir.join("uploads");
        fs::create_dir_all(&uploads_dir)?;

        let month_dir = uploads_dir.join(Utc::now().format("%Y-%m").to_string());
        fs::create_dir_all(&month_dir)?;

        let db_path = app_data_dir.join("journal.db");
        let config_path = app_data_dir.join("config.json");

        Ok(Self {
            app_data_dir,
            db_path,
            config_path,
            uploads_dir,
        })
    }

    pub fn save_uploaded_image(
        &self,
        bytes: &[u8],
        mime_type: &str,
    ) -> Result<SavedUpload, StorageError> {
        let ext = match mime_type.trim().to_ascii_lowercase().as_str() {
            "image/png" => "png",
            "image/jpeg" | "image/jpg" => "jpg",
            "image/webp" => "webp",
            other => {
                return Err(StorageError::Validation(format!(
                    "Unsupported image format ({other}). Allowed: PNG, JPEG, WebP."
                )));
            }
        };

        if bytes.is_empty() || bytes.len() > MAX_UPLOAD_BYTES {
            return Err(StorageError::Validation(format!(
                "Image size must be between 1 byte and {} MB.",
                MAX_UPLOAD_BYTES / (1024 * 1024)
            )));
        }

        let month_folder = Utc::now().format("%Y-%m").to_string();
        let target_dir = self.uploads_dir.join(&month_folder);
        fs::create_dir_all(&target_dir)?;

        let file_name = format!("{}.{}", Uuid::new_v4(), ext);
        let full_path = target_dir.join(&file_name);
        fs::write(&full_path, bytes)?;

        Ok(SavedUpload {
            file_path: format!("/uploads/{}/{}", month_folder, file_name),
            absolute_path: full_path.to_string_lossy().to_string(),
            mime_type: mime_type.to_string(),
            size: bytes.len(),
        })
    }

    pub fn resolve_upload_path(&self, public_path: &str) -> Result<PathBuf, StorageError> {
        if !public_path.starts_with("/uploads/") {
            return Err(StorageError::Validation(
                "Snapshot path must start with /uploads/".to_string(),
            ));
        }

        let relative = public_path.trim_start_matches("/uploads/");
        let candidate = self.uploads_dir.join(relative);
        let canonical_root = self.uploads_dir.canonicalize()?;
        let canonical_target = candidate.canonicalize()?;

        if !canonical_target.starts_with(&canonical_root) {
            return Err(StorageError::Validation(
                "Path traversal outside uploads directory is not allowed.".to_string(),
            ));
        }

        Ok(canonical_target)
    }

    pub fn delete_uploaded_file(&self, public_path: &str) -> Result<(), StorageError> {
        if !public_path.starts_with("/uploads/") {
            return Ok(());
        }
        match self.resolve_upload_path(public_path) {
            Ok(resolved) => {
                if resolved.exists() {
                    fs::remove_file(resolved)?;
                }
                Ok(())
            }
            Err(StorageError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e),
        }
    }

    /// Creates a WAL-consistent SQLite snapshot via `rusqlite::backup::Backup` and packages
    /// `journal.db` + `uploads/` into a `.zip` archive (excluding `config.json` secrets).
    pub fn create_wal_backup_zip(
        &self,
        conn: &Connection,
        dest_zip: Option<PathBuf>,
    ) -> Result<PathBuf, StorageError> {
        let temp_db = std::env::temp_dir()
            .join(format!("journal-backup-{}.db", Uuid::new_v4()));

        let backup_result = (|| -> Result<PathBuf, StorageError> {
            {
                let mut dst_conn = Connection::open(&temp_db)?;
                let backup = Backup::new(conn, &mut dst_conn)?;
                backup.run_to_completion(100, std::time::Duration::from_millis(10), None)?;
            }

            let out_zip = dest_zip.unwrap_or_else(|| {
                let date_str = Utc::now().format("%Y-%m-%d_%H-%M").to_string();
                self.app_data_dir
                    .join(format!("trading-journal-backup-{}.zip", date_str))
            });

            if let Some(parent) = out_zip.parent() {
                fs::create_dir_all(parent)?;
            }

            let zip_file = fs::File::create(&out_zip)?;
            let mut zip = zip::ZipWriter::new(zip_file);
            let options = SimpleFileOptions::default()
                .compression_method(CompressionMethod::Deflated);

            // Add WAL-safe journal.db snapshot
            zip.start_file("journal.db", options)?;
            let mut db_bytes = Vec::new();
            fs::File::open(&temp_db)?.read_to_end(&mut db_bytes)?;
            zip.write_all(&db_bytes)?;

            // Recursively add uploads/
            if self.uploads_dir.exists() {
                add_dir_to_zip(&self.uploads_dir, Path::new("uploads"), &mut zip, options)?;
            }

            zip.finish()?;
            Ok(out_zip)
        })();

        let _ = fs::remove_file(&temp_db);
        backup_result
    }
}

fn add_dir_to_zip<W: Write + std::io::Seek>(
    dir: &Path,
    prefix: &Path,
    zip: &mut zip::ZipWriter<W>,
    options: SimpleFileOptions,
) -> Result<(), StorageError> {
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        let path = entry.path();
        let rel = prefix.join(entry.file_name());
        if path.is_dir() {
            add_dir_to_zip(&path, &rel, zip, options)?;
        } else if path.is_file() {
            let name_in_zip = rel.to_string_lossy().replace('\\', "/");
            zip.start_file(name_in_zip, options)?;
            let mut buf = Vec::new();
            fs::File::open(&path)?.read_to_end(&mut buf)?;
            zip.write_all(&buf)?;
        }
    }
    Ok(())
}

fn copy_dir_if_missing(src: &Path, dst: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if src_path.is_dir() {
            copy_dir_if_missing(&src_path, &dst_path)?;
        } else if src_path.is_file() && !dst_path.exists() {
            fs::copy(&src_path, &dst_path)?;
        }
    }
    Ok(())
}
