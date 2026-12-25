import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Select } from '@zoer/plugin-ui/controls';
import { ReviewModelSelector } from '@zoer/plugin-ui/analysis';
import { host } from '../bridge';
import { rememberedReviewModel } from '../review-workspace/review-model-memory';
import { defaultModel, modelText, type ModelChoice } from './model';
import './ai.css';

/** How long the last-used model gets to answer before the line asks for another. */
const REMEMBERED_WAIT_MS = 8_000;
const useModels = () => useQuery({ queryKey: ['procurement-models'], queryFn: () => host('models'), staleTime: 60_000 });

/**
 * The computer and model for any AI run in the plugin, starting on the last one used in this browser. Zoer's own chat
 * selector does the choosing; older hosts, which don't have it, get a plain list of ready models.
 */
export function ModelPicker({ onChange, disabled }: { onChange(choice: ModelChoice | null): void; disabled?: boolean }) {
  const [remembered] = useState(rememberedReviewModel);
  if (ReviewModelSelector as typeof ReviewModelSelector | undefined) return <ReviewModelSelector request={host} initialChoice={remembered as any} onChange={onChange as any} disabled={disabled} />;
  return <PlainPicker onChange={onChange} disabled={disabled} />;
}

function PlainPicker({ onChange, disabled }: { onChange(choice: ModelChoice | null): void; disabled?: boolean }) {
  const models = useModels(), ready = (models.data?.models ?? []).filter((model: any) => model.authReady), first = defaultModel(models.data)?.modelProfileId ?? '';
  const [picked, setPicked] = useState(''), value = picked || first;
  useEffect(() => { onChange(value ? { modelProfileId: value } : null); }, [value, onChange]);
  return <label className="ai-model-plain"><span>Model</span>
    <Select aria-label="Model" presentation="dropdown" searchable={false} value={value} disabled={disabled || !ready.length} onChange={event => setPicked(event.target.value)}>
      {!ready.length && <option value="">{models.isPending ? 'Loading models…' : 'No ready model'}</option>}
      {ready.map((model: any) => <option key={model.id} value={model.id}>{model.name || model.id}</option>)}
    </Select>
    {!models.isPending && !ready.length && <small>Set up a model profile in Zoer, or start a computer with a signed-in Codex, Claude or OpenCode CLI.</small>}
  </label>;
}

/**
 * The same picker folded to one line, "Model: Codex CLI · gpt-5 · Change", for places where the model is not the point.
 * `startOnActive`: with nothing used before, start on Zoer's active hosted model instead of asking first.
 */
export function ModelLine({ onChange, disabled, startOnActive = false }: { onChange(choice: ModelChoice | null): void; disabled?: boolean; startOnActive?: boolean }) {
  const [remembered] = useState(rememberedReviewModel), models = useModels();
  const [picked, setPicked] = useState<ModelChoice | null>(null);
  const fallback = startOnActive && !remembered ? defaultModel(models.data) : null, choice = picked ?? fallback;
  const key = JSON.stringify(choice);
  useEffect(() => { onChange(choice); }, [key, onChange]);
  const [open, setOpen] = useState(!remembered && !startOnActive);
  // The remembered model may be gone (computer deleted, CLI signed out): the picker then never reports it, so ask.
  const [missing, setMissing] = useState(false), waiting = !!remembered && !choice && !missing;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => { setMissing(true); setOpen(true); }, REMEMBERED_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  const text = modelText(choice, models.data?.models), last = modelText(remembered, models.data?.models);
  return <details className="ai-model-line" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary data-zoer-disclosure=""><span>{text ? <>Model: <strong>{text}</strong></> : waiting ? `Model: checking ${last}…` : startOnActive && models.isPending ? 'Model: checking…' : 'Choose a computer and model'}</span></summary>
    {missing && !choice && <p className="ai-model-note" role="status">{last}, used last time, is not available now. Choose another.</p>}
    {!picked && fallback && <p className="ai-model-note">{text} is Zoer’s active model. It is used until you choose another.</p>}
    <ModelPicker onChange={setPicked} disabled={disabled} />
  </details>;
}
