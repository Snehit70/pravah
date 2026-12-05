import { useCallback, useEffect, useRef, useState } from "react";
import { Keyboard, type ScrollView } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import { openTimeDraft, readTimeDraft, type ScheduleTimeDraft } from "../lib/schedule-time";
import { formatTime12h } from "../lib/task-form";

export function useScheduleTimeEditor(time: string, isScheduleOpen: boolean) {
  const [editor, setEditor] = useState<{ draft: ScheduleTimeDraft; afterDate: boolean } | null>(null);
  const timeDraft = editor?.draft ?? null;
  const isPickingTimeAfterDate = editor?.afterDate ?? false;
  const whenScroll = useRef<ScrollView>(null);
  const keyboardVisible = useKeyboardState((keyboard) => keyboard.isVisible);
  const isEditingTime = timeDraft !== null;
  const timeKeyboardVisible = isScheduleOpen && isEditingTime && keyboardVisible;
  const editedTime = timeDraft && readTimeDraft(timeDraft);
  const canApplyTime = editedTime !== null && Boolean(editedTime || time);
  const applyTimeLabel = editedTime
    ? `Use ${formatTime12h(editedTime)}`
    : time && editedTime === "" ? "Use date only" : "Use time";
  const dismissTimeLabel = isPickingTimeAfterDate ? (time ? "Keep current time" : "Skip time") : "Cancel";

  const revealTimeFields = useCallback(() => {
    if (isScheduleOpen && (isPickingTimeAfterDate || timeKeyboardVisible)) {
      whenScroll.current?.scrollToEnd({ animated: false });
    }
  }, [isPickingTimeAfterDate, isScheduleOpen, timeKeyboardVisible]);
  useEffect(revealTimeFields, [revealTimeFields]);

  const beginTimeEdit = () => setEditor({ draft: openTimeDraft(time), afterDate: false });
  const beginTimeEditAfterDate = useCallback(() => {
    Keyboard.dismiss();
    setEditor({ draft: openTimeDraft(time), afterDate: true });
  }, [time]);
  const resetTimeEdit = useCallback(() => setEditor(null), []);
  const cancelTimeEdit = useCallback(() => {
    Keyboard.dismiss();
    resetTimeEdit();
  }, [resetTimeEdit]);

  const updateTimeDraft = useCallback((next: ScheduleTimeDraft) => {
    setEditor((current) => {
      if (!current) return null;
      const previous = current.draft;
      if (previous.hour === next.hour && previous.minute === next.minute && previous.period === next.period) {
        return current;
      }
      return { draft: next, afterDate: current.afterDate };
    });
  }, []);

  return {
    timeDraft, isEditingTime, isPickingTimeAfterDate, timeKeyboardVisible, editedTime, canApplyTime, applyTimeLabel,
    dismissTimeLabel, whenScroll, revealTimeFields, beginTimeEdit, beginTimeEditAfterDate, resetTimeEdit,
    cancelTimeEdit, updateTimeDraft,
  };
}
