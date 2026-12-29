export class LatestFXRequest {
  private generation = 0;
  private key: string;

  constructor(key: string) {
    this.key = key;
  }

  updateKey(key: string): void {
    if (key === this.key) return;
    this.key = key;
    this.generation += 1;
  }

  start(key: string): number {
    this.updateKey(key);
    this.generation += 1;
    return this.generation;
  }

  isCurrent(requestId: number, key: string): boolean {
    return requestId === this.generation && key === this.key;
  }

  invalidate(): void {
    this.generation += 1;
  }
}
