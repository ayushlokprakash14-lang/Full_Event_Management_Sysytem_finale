import type { Response } from 'express';

interface StreamClient {
  id: string;
  organiserId: string;
  res: Response;
}

const clients = new Map<string, StreamClient>();

export function registerOrganiserStream(clientId: string, organiserId: string, res: Response): void {
  clients.set(clientId, { id: clientId, organiserId, res });
}

export function unregisterOrganiserStream(clientId: string): void {
  clients.delete(clientId);
}

export function notifyOrganiserUpdate(organiserId: string, payload: Record<string, unknown>): void {
  const data = `data: ${JSON.stringify({ ...payload, timestamp: new Date().toISOString() })}\n\n`;
  for (const [id, client] of clients.entries()) {
    if (client.organiserId === organiserId) {
      try {
        client.res.write(data);
      } catch {
        clients.delete(id);
      }
    }
  }
}
