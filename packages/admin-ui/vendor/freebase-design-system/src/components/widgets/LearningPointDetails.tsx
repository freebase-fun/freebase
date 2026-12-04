import { useState, useCallback } from "react";
import { DetailsWidget } from "./DetailsWidget";
import { Icon } from "../primitives/Icon";
import { BloomBars, type ModalityRecord } from "../displays/BloomBars";
import styles from "./LearningPointDetails.module.css";

export interface LearningPointDetailsExample {
  sentence: string;
  source?: string;
}

export interface LearningPointDetailsProps {
  label?: string;
  tags?: string[];
  ipa?: string;
  explanation?: string;
  connotation?: string;
  examples?: LearningPointDetailsExample[];
  progressEntries?: ModalityRecord[];
  contextSentence?: string;
  notes?: string;
  onSaveNotes?: (notes: string) => void;
  onAlreadyKnow?: () => void;
  onRemove?: () => void;
}

export function LearningPointDetails({
  label = "serendipity",
  tags = ["noun"],
  ipa = "ˌser.ənˈdɪp.ə.ti",
  explanation = "Finding something good without looking for it.",
  connotation = "Often used for happy accidents or unexpected discoveries.",
  examples = [
    {
      sentence: "Meeting my best friend on that delayed flight was pure serendipity.",
      source: "Travel Stories",
    },
  ],
  progressEntries = [
    { modality: "reading", bloomLevel: 1, score: 4 },
    { modality: "listening", bloomLevel: 1, score: 3 },
  ],
  contextSentence,
  notes = "",
  onSaveNotes,
  onAlreadyKnow,
  onRemove,
}: LearningPointDetailsProps) {
  return (
    <DetailsWidget title={label} tags={tags}>
      {ipa && <span className={styles.ipa}>/{ipa}/</span>}

      {explanation && (
        <div className={styles.section}>
          <p className={styles.definition}>{explanation}</p>
        </div>
      )}

      {connotation && <p className={styles.connotation}>{connotation}</p>}

      {examples && examples.length > 0 && (
        <div className={styles.section}>
          <h3 className={styles.sectionTitle}>Examples</h3>
          <ul className={styles.exampleList}>
            {examples.map((ex, i) => (
              <li key={i} className={styles.example}>
                <span className={styles.exampleSentence}>{ex.sentence}</span>
                {ex.source && (
                  <span className={styles.exampleSource}>{ex.source}</span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className={styles.section}>
        <h3 className={styles.sectionTitle}>Progress</h3>
        <BloomBars records={progressEntries} />
      </div>

      {contextSentence && (
        <div className={styles.section}>
          <h3 className={styles.sectionTitle}>Context</h3>
          <p className={styles.contextSentence}>{contextSentence}</p>
        </div>
      )}

      <NotesEditor
        notes={notes}
        onSave={(next) => onSaveNotes?.(next)}
      />

      <div className={styles.controls}>
        <button
          type="button"
          className={styles.controlButton}
          onClick={onAlreadyKnow}
        >
          <Icon name="check" size={12} />
          I already know this
        </button>
        <button
          type="button"
          className={styles.controlButtonDanger}
          onClick={onRemove}
        >
          <Icon name="trash-2" size={12} />
          Remove
        </button>
      </div>
    </DetailsWidget>
  );
}

function NotesEditor({
  notes,
  onSave,
}: {
  notes: string;
  onSave: (notes: string) => void;
}) {
  const [value, setValue] = useState(notes);
  const [editing, setEditing] = useState(false);

  const handleSave = useCallback(() => {
    onSave(value);
    setEditing(false);
  }, [value, onSave]);

  if (!editing) {
    return (
      <div className={styles.section}>
        <div className={styles.notesHeader}>
          <h3 className={styles.sectionTitle}>Notes</h3>
          <button
            type="button"
            className={styles.editButton}
            onClick={() => setEditing(true)}
          >
            <Icon name="edit-2" size={12} />
          </button>
        </div>
        <p className={styles.notesText}>
          {value || <span className={styles.notesEmpty}>No notes yet</span>}
        </p>
      </div>
    );
  }

  return (
    <div className={styles.section}>
      <h3 className={styles.sectionTitle}>Notes</h3>
      <textarea
        className={styles.notesTextarea}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        rows={3}
        autoFocus
      />
      <div className={styles.notesActions}>
        <button
          type="button"
          className={styles.notesSave}
          onClick={handleSave}
        >
          Save
        </button>
        <button
          type="button"
          className={styles.notesCancel}
          onClick={() => {
            setValue(notes);
            setEditing(false);
          }}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
