import { EventEmitter } from 'node:events';

export type RealtimeEventType =
  | 'connected'
  | 'signal_released'
  | 'signal_updated'
  | 'chart_alert_updated'
  | 'notification_created'
  | 'chat_typing'
  | 'chat_message_created'
  | 'chat_message_updated'
  | 'chat_message_deleted'
  | 'chat_room_updated'
  | 'chat_reaction_updated'
  | 'support_message_created'
  | 'dm_message_created'
  | 'live_class_updated';

export interface RealtimeEnvelope {
  type: RealtimeEventType;
  targetUserId?: string | null;
  targetPlans?: string[];
  payload: Record<string, unknown>;
  serverNow: string;
}

const bus = new EventEmitter();
bus.setMaxListeners(500);

export function broadcastRealtimeEvent(event: Omit<RealtimeEnvelope, 'serverNow'>): void {
  const full: RealtimeEnvelope = {
    ...event,
    serverNow: new Date().toISOString(),
  };
  bus.emit('signal-hub-event', full);
}

export function subscribeRealtimeEvents(listener: (event: RealtimeEnvelope) => void): () => void {
  bus.on('signal-hub-event', listener);
  return () => {
    bus.off('signal-hub-event', listener);
  };
}
