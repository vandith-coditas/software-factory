import type { ConfigService } from '../config/service';
import type { EventBus } from '../events/bus';
import type { Knowledge } from '../knowledge/knowledge';
import type { Tracer } from '../observability/tracer';
import type { Llm } from '../llm/types';
import type { ArtifactStore } from '../store/artifacts';
import type { Store } from '../store/store';

export interface StageContext {
  runId: string; workdir: string; requirement: string; env?: Record<string, string>;
  llm: Llm; artifacts: ArtifactStore; bus: EventBus; store: Store; config: ConfigService; knowledge: Knowledge; tracer?: Tracer;
  /** Design docs (Sunset, impeccable, ui-ux-pro-max). Looked up from the machine when absent; tests inject their own. */
  skills?: import('../skills').SkillSources;
}
