import { invoke } from '@tauri-apps/api/core';

export interface BackupManifest {
  format: string;
  version: number;
  createdAt: string;
  schoolName: string;
  dbSize: number;
  saltSize: number;
  dbSha256: string;
  saltSha256: string;
}

export interface GdriveStatus {
  clientConfigured: boolean;
  connected: boolean;
  autoBackupEnabled: boolean;
  accountEmail: string;
  accountName: string;
  lastBackupAt: string;
  lastBackupName: string;
  lastStatus: string;
  backupInProgress: boolean;
}

export interface DriveBackupItem {
  id: string;
  name: string;
  sizeBytes: number;
  createdTime: string;
  modifiedTime: string;
}

export interface PreparedDriveRestore {
  stagingPath: string;
  fileName: string;
  manifest: BackupManifest;
}

export const EMPTY_GDRIVE_STATUS: GdriveStatus = {
  clientConfigured: false,
  connected: false,
  autoBackupEnabled: false,
  accountEmail: '',
  accountName: '',
  lastBackupAt: '',
  lastBackupName: '',
  lastStatus: '',
  backupInProgress: false,
};

export function exportLocalBackup(targetPath: string): Promise<BackupManifest> {
  return invoke<BackupManifest>('backup_export_local', { targetPath });
}

export function inspectBackupArchive(archivePath: string): Promise<BackupManifest> {
  return invoke<BackupManifest>('backup_inspect_archive', { archivePath });
}

export function restoreBackupArchive(
  archivePath: string,
  pin: string,
  cleanupAfter = false,
): Promise<BackupManifest> {
  return invoke<BackupManifest>('backup_restore_archive', {
    archivePath,
    pin,
    cleanupAfter,
  });
}

export function getGdriveStatus(): Promise<GdriveStatus> {
  return invoke<GdriveStatus>('gdrive_status');
}

export function connectGdrive(): Promise<GdriveStatus> {
  return invoke<GdriveStatus>('gdrive_connect');
}

export function disconnectGdrive(): Promise<GdriveStatus> {
  return invoke<GdriveStatus>('gdrive_disconnect');
}

export function setGdriveAutoBackup(enabled: boolean): Promise<GdriveStatus> {
  return invoke<GdriveStatus>('gdrive_set_auto_backup', { enabled });
}

export function backupToGdriveNow(): Promise<GdriveStatus> {
  return invoke<GdriveStatus>('gdrive_backup_now');
}

export function listGdriveBackups(): Promise<DriveBackupItem[]> {
  return invoke<DriveBackupItem[]>('gdrive_list_backups');
}

export function prepareDriveRestore(
  fileId: string,
  fileName: string,
): Promise<PreparedDriveRestore> {
  return invoke<PreparedDriveRestore>('gdrive_prepare_restore', { fileId, fileName });
}
