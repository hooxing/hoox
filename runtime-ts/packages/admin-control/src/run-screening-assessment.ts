import {
  type RunScreeningAssessment,
  type RunScreeningFileFact,
  type RunScreeningQuestionResult,
  runScreeningQuestionKeys,
} from "@hoox/protocol";

export type ScreeningQuestion = RunScreeningQuestionResult["question"];
export type ScreeningJudgments = Partial<
  Record<ScreeningQuestion, Pick<RunScreeningQuestionResult, "state" | "evidence" | "basis">>
>;

type Criteria = Readonly<Record<string, string>> | readonly string[];
type Question = { readonly type: string; readonly criteria?: Criteria };

function record(value: unknown): Readonly<Record<string, unknown>> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function probability(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
}

function rawAnswer(definition: Question, value: unknown) {
  const answer = record(value);
  if (answer.type !== definition.type) return {};
  const confidence = probability(answer.confidence) ? { confidence: answer.confidence } : {};
  if (definition.type === "noul")
    return {
      ...confidence,
      ...(probability(answer.noul) ? { probability: answer.noul } : {}),
    };
  // 供应商的自由字段、标签文本、图例和不在题组中的键永远不落库。
  const source = record(answer.probabilities);
  const values = Object.keys(definition.criteria ?? {}).flatMap((key) => {
    const probabilityValue = source[key];
    return probability(probabilityValue) ? [[key, probabilityValue] as const] : [];
  });
  return {
    ...confidence,
    ...(values.length ? { distribution: Object.fromEntries(values) } : {}),
    ...(definition.type === "score" &&
    typeof answer.score === "number" &&
    Number.isFinite(answer.score) &&
    answer.score >= 0 &&
    answer.score <= 4
      ? { score: answer.score }
      : {}),
  };
}

export function screeningAssessment(input: {
  version: RunScreeningAssessment["version"];
  definitions: Partial<Record<ScreeningQuestion, Question>>;
  answers?: Readonly<Record<string, unknown>>;
  judgments?: ScreeningJudgments;
  files?: readonly RunScreeningFileFact[];
  coverage?: RunScreeningAssessment["coverage"];
  skipped?: boolean;
}): RunScreeningAssessment {
  return {
    version: input.version,
    files: [...(input.files ?? [])],
    questions: runScreeningQuestionKeys.map((question) => {
      const definition = input.definitions[question];
      const verdict = input.judgments?.[question];
      return {
        question,
        state:
          verdict?.state ??
          (!definition || input.skipped ? "not_applicable" : "insufficient_evidence"),
        ...(verdict?.evidence ? { evidence: verdict.evidence } : {}),
        ...(verdict?.basis ? { basis: verdict.basis } : {}),
        ...(definition ? rawAnswer(definition, input.answers?.[question]) : {}),
      };
    }),
    ...(input.coverage ? { coverage: input.coverage } : {}),
  };
}
