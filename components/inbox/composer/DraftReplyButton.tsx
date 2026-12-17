"use client";
import { Button } from "@/components/ui/button";
import { ClockCounterClockwise, Sparkle } from "@/lib/ui/icons";
import { useDraftReply } from "@/hooks/inbox/useDraftReply";

interface Props {
  conversationId: string;
  onDraft: (text: string) => void;
  disabled?: boolean;
}

/**
 * Rascunhos sob demanda: resposta comum e retomada contextual. Os dois apenas
 * preenchem o composer; revisão e envio continuam sendo decisões humanas.
 */
export function DraftReplyButton({ conversationId, onDraft, disabled }: Props) {
  const mutation = useDraftReply();

  return (
    <div className="flex shrink-0 items-center">
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="h-9 w-9 shrink-0"
        aria-label="Sugerir resposta"
        title="Sugerir resposta"
        aria-busy={mutation.isPending}
        disabled={disabled || mutation.isPending}
        onClick={() => {
          mutation.mutate({ conversationId, mode: "reply" }, {
            onSuccess: (res) => onDraft(res.data.draft),
          });
        }}
      >
        <Sparkle size={18} weight={mutation.isPending ? "duotone" : "regular"} aria-hidden />
      </Button>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="h-9 w-9 shrink-0"
        aria-label="Sugerir follow-up contextual"
        title="Sugerir follow-up contextual"
        aria-busy={mutation.isPending}
        disabled={disabled || mutation.isPending}
        onClick={() => {
          mutation.mutate({ conversationId, mode: "followup" }, {
            onSuccess: (res) => onDraft(res.data.draft),
          });
        }}
      >
        <ClockCounterClockwise
          size={18}
          weight={mutation.isPending ? "duotone" : "regular"}
          aria-hidden
        />
      </Button>
    </div>
  );
}
