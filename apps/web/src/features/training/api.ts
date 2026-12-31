import { apiJson, buildApiUrl } from "../../api/client";
import type { TrainingDecision, TrainingList, TrainingOptions, TrainingRun } from "./types";

const path = "/api/training";

export function listTraining(before?: number) {
  return apiJson<TrainingList>(buildApiUrl(path, { before: before?.toString() }), undefined, { silent: true });
}

export function loadTraining(id: number) {
  return apiJson<TrainingRun>(buildApiUrl(`${path}/${id}`), undefined, { silent: true });
}

function post(url: string, payload: TrainingOptions | TrainingDecision) {
  return apiJson<TrainingRun>(buildApiUrl(url), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  }, { silent: true });
}

export function startTraining(options: TrainingOptions) {
  return post(path, options);
}

export function submitDecision(id: number, decision: TrainingDecision) {
  return post(`${path}/${id}/decisions`, decision);
}
