export function createNativePostgresFixture(config: { port: number }): Promise<{
  initialise(): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
}>;
