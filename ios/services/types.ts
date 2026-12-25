/** Typisierungen für Federwerk iOS – Federwerk-Backend und Notizen. */

export type CraftImport = {
  id: string;
  kind: string;
  title: string;
  file_uri: string | null;
  size: number;
  created: string;
  synced: number;
};

export type PbNote = {
  id?: string;
  title: string;
  starred?: boolean;
  image_data?: string | null;
  created?: string;
  updated?: string;
};

export type SyncResult = {
  ok: boolean;
  uploaded: number;
  deleted: number;
  error?: string;
};

export type PkNoteDraft = {
  id: string;
  title: string;
  image_data: string | null;
  created: string;
  updated: string;
  starred: boolean;
};
