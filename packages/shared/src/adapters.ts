import { z } from 'zod';

export interface HttpRequest {
  readonly url: string;
  readonly method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD';
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly timeoutMs: number;
}

export interface HttpResponse {
  readonly status: number;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

export interface HttpAdapter {
  /** Return the HTTP response (including non-2xx); reject on transport errors or timeout. */
  request(request: HttpRequest): Promise<HttpResponse>;
}

export interface StorageAdapter {
  /** Load bundled read-only knowledge bytes for sql.js; there is no database write method. */
  loadDrugDatabase(): Promise<Uint8Array>;
  /** App configuration stays in client-local storage; validate the value on read. */
  readConfig(key: string): Promise<unknown>;
  writeConfig(key: string, value: unknown): Promise<void>;
  deleteConfig(key: string): Promise<void>;
}

export const MediaSourceSchema = z.enum(['CAMERA', 'GALLERY', 'FILE', 'CLIPBOARD']);
export type MediaSource = z.infer<typeof MediaSourceSchema>;
export const MAX_MEDICATION_IMAGE_EDGE_PX = 1280;
export const MedicationImageSchema = z.strictObject({
  bytes: z.instanceof(Uint8Array).refine((bytes) => bytes.length > 0, '图片不能为空'),
  mediaType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  width: z.int().min(1).max(MAX_MEDICATION_IMAGE_EDGE_PX),
  height: z.int().min(1).max(MAX_MEDICATION_IMAGE_EDGE_PX),
});
export type MedicationImage = z.infer<typeof MedicationImageSchema>;

export interface MediaAdapter {
  readonly supportedSources: readonly MediaSource[];
  /** Return null on user cancellation; reject on capture or compression errors. */
  acquireMedicationImage(source: MediaSource): Promise<MedicationImage | null>;
}
