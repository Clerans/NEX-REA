import { InProcessStreamBroker, type GenerationEventRecord, type StreamBroker } from "@nexvision/conversations";
import type { Redis } from "ioredis";

export class RedisStreamBroker implements StreamBroker {
  private readonly local = new InProcessStreamBroker();
  private readonly subscriber: Redis;
  private readonly cancelPrefix = "gen:cancel:";

  constructor(private readonly publisher: Redis) {
    this.subscriber = publisher.duplicate();
    this.subscriber.on("message", (channel, _msg) => {
      if (channel.startsWith(this.cancelPrefix)) {
        const genId = channel.slice(this.cancelPrefix.length);
        void this.local.abortGeneration(genId);
      }
    });
  }

  public registerAbortController(generationId: string, controller: AbortController): void {
    this.local.registerAbortController(generationId, controller);
    void this.subscriber.subscribe(`${this.cancelPrefix}${generationId}`);
  }

  public unregisterAbortController(generationId: string): void {
    this.local.unregisterAbortController(generationId);
    void this.subscriber.unsubscribe(`${this.cancelPrefix}${generationId}`);
  }

  public async abortGeneration(generationId: string): Promise<boolean> {
    const abortedLocally = await this.local.abortGeneration(generationId);
    await this.publisher.publish(`${this.cancelPrefix}${generationId}`, "abort");
    return abortedLocally;
  }

  public async publishEvent(generationId: string, event: GenerationEventRecord): Promise<void> {
    await this.local.publishEvent(generationId, event);
  }

  public subscribe(
    generationId: string,
    onEvent: (event: GenerationEventRecord) => void,
    onDone: () => void,
  ): () => void {
    return this.local.subscribe(generationId, onEvent, onDone);
  }

  public async close(): Promise<void> {
    await this.subscriber.quit();
  }
}
