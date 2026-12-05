import type {
  DatasetHost,
  PluginManifestV1,
  PluginProjectSession,
} from "@gim/plugin-api";

export type PanelProject = PluginProjectSession;

export interface PanelInstallation {
  readonly installationId: string;
  readonly manifest: PluginManifestV1;
  readonly enabled: boolean;
  readonly runtimeUnavailableReason?: string | null;
  readonly canRollback?: boolean;
  readonly configRevision: number;
  /** Installation and current project public values. Never include secret values here. */
  readonly values: Readonly<Record<string, string>>;
  readonly storedSecrets: readonly string[];
}

export interface PluginPanelState {
  readonly project: PanelProject | null;
  readonly installations: readonly PanelInstallation[];
}

export interface PluginPanelAdapter {
  dispose?(): void;
  readonly datasets: DatasetHost;
  read(): Promise<PluginPanelState>;
  /** The native adapter owns file selection, permission review and source verification. */
  install(): Promise<void>;
  setEnabled(installationId: string, enabled: boolean): Promise<void>;
  uninstall(installationId: string): Promise<void>;
  rollback?(installationId: string): Promise<void>;
  saveSettings(
    installationId: string,
    project: PanelProject | null,
    changes: Readonly<Record<string, string>>,
  ): Promise<void>;
  clearBinding?(installationId: string, project: PanelProject): Promise<void>;
  testConnection(installationId: string): Promise<void>;
}

export interface PluginPanel {
  refresh(): Promise<void>;
  closeDetail(): boolean;
  dispose(): void;
}

export interface PluginPanelOptions {
  readonly openSettings?: () => void;
  readonly closeData?: () => void;
  readonly onSettingsChanged?: () => void;
  readonly onDetailChanged?: (open: boolean) => void;
}
