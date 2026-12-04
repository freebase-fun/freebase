import { useState, useEffect, useCallback } from "react";
import type { ScaffoldingLevel } from "./GapComposition";
import { SpeakingContentDisplay } from "../displays/SpeakingContentDisplay";
import { RecordingBar, type RecPhase } from "../inputs/RecordingBar";
import { SelfScoreGrid } from "../inputs/SelfScoreGrid";

export interface SpeakingCompositionProps {
  exerciseKey?: string;
  scaffoldingLevel?: ScaffoldingLevel;
  word?: string;
  sentence?: string;
  sentenceAudioUrl?: string;
  translatedSentence?: string;
  imageUrl?: string;
  onScore?: (score: number, payload?: Record<string, unknown>) => void;
}

export function SpeakingComposition({
  exerciseKey = "speak-1",
  scaffoldingLevel = "scaffolded",
  word = "serendipity",
  sentence = "Meeting my best friend on that delayed flight was pure serendipity.",
  sentenceAudioUrl,
  translatedSentence = "Conocer a mi mejor amigo en ese vuelo retrasado fue pura serendipia.",
  imageUrl,
  onScore,
}: SpeakingCompositionProps) {
  const isScaffolded = scaffoldingLevel === "scaffolded";

  const [phase, setPhase] = useState<RecPhase | "scored">("idle");
  const [selectedScore, setSelectedScore] = useState<number | null>(null);

  useEffect(() => {
    setPhase("idle");
    setSelectedScore(null);
  }, [exerciseKey]);

  const handlePhaseChange = useCallback((next: RecPhase) => {
    setPhase(next);
  }, []);

  const handleScore = useCallback(
    (score: number) => {
      setPhase("scored");
      setSelectedScore(score);
      onScore?.(score, { selfScore: score });
    },
    [onScore],
  );

  const title = isScaffolded
    ? "Listen, then repeat"
    : "Read the sentence aloud";

  return (
    <>
      <SpeakingContentDisplay
        title={title}
        imageUrl={imageUrl}
        audioUrl={isScaffolded ? sentenceAudioUrl : undefined}
        sentence={sentence}
        emphasisWord={word}
        l1={isScaffolded ? translatedSentence : undefined}
      />

      <RecordingBar
        resetKey={exerciseKey}
        onPhaseChange={handlePhaseChange}
      />

      {(phase === "recorded" || phase === "scored") && (
        <SelfScoreGrid
          prompt="How did you do?"
          labels={{
            1: "Again",
            2: "Hard",
            3: "Good",
            4: "Easy",
          }}
          selected={selectedScore ?? undefined}
          onScore={handleScore}
        />
      )}
    </>
  );
}
