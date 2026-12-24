import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { VercelStructuredModelAdapter, type ByokModelConfig, type StructuredModelAdapter } from './structured';

export type { ByokModelConfig, RiskClassification, StructuredModelAdapter, StructuredAdapterOptions } from './structured';
export { VercelStructuredModelAdapter } from './structured';
export { createSafetySupervisorAdapter, type CreateSafetySupervisorAdapterOptions } from './supervisor-adapter';
export {
  classifyConnectionError,
  createModelClient,
  isProxyAllowedUrl,
  ProviderClientError,
  testProviderConnection,
  testVisionCapability,
  validateDirectEndpointUrl,
  type ConnectionErrorCode,
  type ConnectionTestResult,
  type CreateModelClientOptions,
  type ModelClient,
  type TestProviderConnectionOptions,
} from './factory';

export function createByokAdapter(config: ByokModelConfig, options?: { fetch?: typeof globalThis.fetch }): StructuredModelAdapter {
  const provider = createOpenAICompatible({
    name: 'takepill-byok',
    apiKey: config.apiKey,
    baseURL: config.baseURL,
    fetch: options?.fetch,
    // The wire format stays json_object; structured outputs are handled by prompt + Zod.
    supportsStructuredOutputs: false,
  });
  const reasoningModel = provider(config.model);
  const visionModel = config.visionModel ? provider(config.visionModel) : reasoningModel;
  return new VercelStructuredModelAdapter(config, reasoningModel, visionModel, {
    protocol: 'openai-compatible',
    supportsStructuredOutputs: false,
  });
}
