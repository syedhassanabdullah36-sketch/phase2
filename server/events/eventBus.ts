/**
 * In-process typed domain event bus foundation.
 *
 * NOTE: This in-memory bus is strictly a modular-monolith boundary primitive.
 * Durable delivery requires an authoritative PostgreSQL transactional outbox
 * table once original DISTROVA schemas are reconciled.
 */

import type { DomainEventEnvelope, EventHandlerRegistration } from '../../src/shared/events.ts';

const MAX_SEEN_KEYS = 5000;

export interface PublishResult {
  readonly eventId: string;
  readonly deduplicated: boolean;
  readonly dispatchedCount: number;
}

export class DomainEventBus {
  private readonly handlers = new Map<string, EventHandlerRegistration[]>();
  private readonly seenIdempotencyKeys = new Set<string>();

  register<TPayload>(registration: EventHandlerRegistration<TPayload>): () => void {
    const existing = this.handlers.get(registration.eventType) ?? [];
    const entry = registration as EventHandlerRegistration;
    this.handlers.set(registration.eventType, [...existing, entry]);

    return () => {
      const current = this.handlers.get(registration.eventType) ?? [];
      this.handlers.set(
        registration.eventType,
        current.filter((item) => item !== entry),
      );
    };
  }

  async publish<TType extends string, TPayload>(
    event: DomainEventEnvelope<TType, TPayload>,
  ): Promise<PublishResult> {
    const dedupeKey = JSON.stringify([event.tenantId, event.eventType, event.idempotencyKey]);
    if (this.seenIdempotencyKeys.has(dedupeKey)) {
      return {
        eventId: event.eventId,
        deduplicated: true,
        dispatchedCount: 0,
      };
    }

    if (this.seenIdempotencyKeys.size >= MAX_SEEN_KEYS) {
      const firstKey = this.seenIdempotencyKeys.values().next().value;
      if (firstKey !== undefined) {
        this.seenIdempotencyKeys.delete(firstKey);
      }
    }
    this.seenIdempotencyKeys.add(dedupeKey);

    const registered = this.handlers.get(event.eventType) ?? [];
    let dispatchedCount = 0;

    for (const registration of registered) {
      await registration.handle(event);
      dispatchedCount += 1;
    }

    return {
      eventId: event.eventId,
      deduplicated: false,
      dispatchedCount,
    };
  }

  listSubscriptions(): readonly { readonly eventType: string; readonly count: number }[] {
    return Array.from(this.handlers.entries()).map(([eventType, list]) => ({
      eventType,
      count: list.length,
    }));
  }
}

export const domainEventBus = new DomainEventBus();
