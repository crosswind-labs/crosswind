export function verifyWebhook(options: {
  body: string | Uint8Array;
  timestamp: string | null;
  signature: string | null;
  secret: string;
  now?: number;
}): boolean;
