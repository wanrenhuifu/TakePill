import { FAERS_LIMITATION } from '@pillclear/shared';
import type { EvidenceItem } from '@pillclear/shared';
import { CachedHttpJsonClient } from './http';

const jsonHeaders = { Accept: 'application/json' } as const;
function encode(value: string): string { return encodeURIComponent(value); }
function evidence(source: EvidenceItem['source'], title: string, excerpt: string, sourceReference: string): EvidenceItem {
  if (source === 'OPENFDA_FAERS') return { id: 'E1', source, title, excerpt, sourceReference, limitation: FAERS_LIMITATION };
  return { id: 'E1', source, title, excerpt, sourceReference };
}

export class PublicSourceTools {
  public constructor(private readonly client: CachedHttpJsonClient) {}

  public async rxNorm(name: string): Promise<unknown> {
    return this.client.getJson(`https://rxnav.nlm.nih.gov/REST/rxcui.json?name=${encode(name)}`, 'RxNorm');
  }
  public async openFdaLabel(query: string): Promise<unknown> {
    return this.client.getJson(`https://api.fda.gov/drug/label.json?search=${encode(query)}&limit=1`, 'openFDA label');
  }
  public async openFdaEvents(query: string): Promise<unknown> {
    return this.client.getJson(`https://api.fda.gov/drug/event.json?search=${encode(query)}&limit=1`, 'openFDA event');
  }
  public async openFdaEnforcement(): Promise<unknown> {
    return this.client.getJson('https://api.fda.gov/drug/enforcement.json?sort=report_date:desc&limit=1', 'openFDA enforcement');
  }
  public async dailyMed(query: string): Promise<unknown> {
    return this.client.getJson(`https://dailymed.nlm.nih.gov/dailymed/services/v2/spls.json?drug_name=${encode(query)}&pagesize=1`, 'DailyMed');
  }
  public async dsld(name: string): Promise<unknown> {
    return this.client.getJson(`https://api.ods.od.nih.gov/dsld/v9/search-filter?q=${encode(name)}&size=1`, 'NIH DSLD');
  }

  public static faersEvidence(excerpt: string): EvidenceItem {
    return evidence('OPENFDA_FAERS', 'openFDA 不良事件频次', excerpt, 'openfda:drug/event');
  }
}

export interface McpEvidencePlugin {
  readonly name: string;
  query(input: { readonly ingredient: string; readonly profileId: string }): Promise<readonly EvidenceItem[]>;
}

export async function queryMcpPlugins(plugins: readonly McpEvidencePlugin[], input: { readonly ingredient: string; readonly profileId: string }): Promise<{ evidence: readonly EvidenceItem[]; warnings: readonly string[] }> {
  const evidenceItems: EvidenceItem[] = [];
  const warnings: string[] = [];
  for (const plugin of plugins) {
    try { evidenceItems.push(...await plugin.query(input)); }
    catch (error) { warnings.push(`MCP ${plugin.name} 已断开：${error instanceof Error ? error.message : '未知错误'}`); }
  }
  return { evidence: evidenceItems, warnings };
}
