export interface AssetFields {
  id: number;
  title: string;
  fileName: string | null;
  width: number | null;
  height: number | null;
  fileSize: number | null;
  createdOn: string | null;
  thumbUrl: string | null;
}

export type HashedRecord = AssetFields & {
  status: 'hashed';
  hash: string;
  blank: boolean;
  attempts: number;
};

export type FailedRecord = AssetFields & {
  status: 'failed';
  error: string;
  attempts: number;
};

export type NoRenditionRecord = AssetFields & {
  status: 'no-rendition';
  attempts: number;
};

export type AssetRecord = HashedRecord | FailedRecord | NoRenditionRecord;

export interface ScanState {
  scrollUrl: string | null;
  enumerationComplete: boolean;
  updatedAt?: string;
}

export interface DuplicateGroup {
  primary: HashedRecord;
  matches: { asset: HashedRecord; distance: number }[];
}

export interface RenditionLink {
  href?: string;
}

export type Renditions = Record<
  string,
  RenditionLink | RenditionLink[] | undefined
>;

export interface DamEntity {
  id: number;
  created_on?: string;
  renditions?: Renditions;
  properties?: {
    Title?: string;
    FileName?: string;
    FileProperties?: { properties?: Record<string, unknown> };
    Renditions?: Renditions;
  };
}

export interface ScrollPage {
  items?: DamEntity[];
  next?: { href?: string };
}
