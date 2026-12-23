import type { CronJobInput, CronJobSummary } from "../../shared/protocol";

export interface CronDraft {
  name: string; schedule: string; prompt: string; deliver: string; script: string; noAgent: boolean;
  modelChoice: string; skills: string[]; workdir: string; repeat: string; enabledToolsets: string[] | null; contextFrom: string[];
}
export function cronDraft(job?: CronJobSummary): CronDraft {
  return { name: job && job.name !== job.id ? job.name : "", schedule: "", prompt: job?.prompt ?? "", deliver: job?.deliver ?? "local",
    script: job?.script ?? "", noAgent: job?.noAgent ?? false,
    modelChoice: job?.model || job?.provider ? JSON.stringify([job.provider ?? "", job.model ?? ""]) : "",
    skills: job?.skills ?? [], workdir: job?.workdir ?? "", repeat: job?.repeat?.times ? String(job.repeat.times) : "",
    enabledToolsets: job?.enabledToolsets ?? null, contextFrom: job?.contextFrom ?? [] };
}

/** PUT은 바뀐 필드만 보낸다. 서버가 보유한 미표시 필드·repeat.completed를 복제하지 않는다. */
export function cronDraftInput(d: CronDraft, original?: CronJobSummary): CronJobInput {
  const base = cronDraft(original), input: CronJobInput = {};
  for (const key of ["name", "deliver", "noAgent"] as const) if (!original || d[key] !== base[key]) {
    Object.assign(input, { [key]: typeof d[key] === "string" ? (d[key] as string).trim() : d[key] });
  }
  if (!original || d.prompt !== base.prompt || (d.noAgent && !base.noAgent)) input.prompt = d.noAgent ? "" : d.prompt;
  if ((!original && d.script.trim()) || (original && d.script !== base.script)) input.script = d.script.trim();
  if (!original || d.schedule.trim()) input.schedule = d.schedule.trim();
  if (d.modelChoice !== base.modelChoice) {
    const [provider, model] = d.modelChoice ? JSON.parse(d.modelChoice) as [string, string] : [null, null];
    input.provider = provider || null; input.model = model || null;
  }
  if (d.workdir !== base.workdir) input.workdir = d.workdir.trim() || null;
  if (d.repeat !== base.repeat) {
    if (d.repeat.trim() && (!/^\d+$/.test(d.repeat.trim()) || !Number.isSafeInteger(Number(d.repeat)) || Number(d.repeat) < 1)) throw new Error("반복 횟수는 1 이상의 정수로 입력해주세요.");
    input.repeat = d.repeat.trim() ? Number(d.repeat) : null;
  }
  for (const key of ["skills", "enabledToolsets", "contextFrom"] as const) {
    if (JSON.stringify(d[key]) !== JSON.stringify(base[key])) Object.assign(input, { [key]: d[key] });
  }
  return input;
}
