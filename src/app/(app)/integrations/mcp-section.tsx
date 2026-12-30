"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { AssistantLately, AssistantReads } from "@/components/assistant-reads";
import { CopyField } from "@/components/copy-field";
import { FormMessage } from "@/components/form-message";
import { Textarea } from "@/components/textarea";
import { useToast } from "@/components/toast";
import { Button } from "@/components/ui/button";
import { useErrorText } from "@/lib/error-text";
import { useLongTask } from "@/lib/use-long-task";
import type { GrantRow } from "@/lib/oauth-grants";
import { decodeTokensAction, disconnectAssistantAction } from "./actions";
import { ConfirmRemove } from "./meta-form";

/** How to connect an AI assistant, what it sees of people, and what the tokens in its texts stand for. */
export function McpSection({ address, assistants, signIn }: { address: string; assistants: GrantRow[]; /** False at a plain http address: keys only. */ signIn: boolean }) {
  const t = useTranslations("integrations.api");
  const reads = useTranslations("assistantReads");
  const errorText = useErrorText();
  const [text, setText] = useState("");
  const [decoded, setDecoded] = useState<{ text: string; unknown: number; same: boolean } | null>(null);
  const [error, setError] = useState<string>();
  const [pending, start] = useLongTask();
  const format = useFormatter();
  const toast = useToast();

  return (
    <>
      <section aria-labelledby="mcp-title" className="grid gap-4">
        <h3 id="mcp-title" className="text-sm font-medium">
          {t("mcp.title")}
        </h3>
        <AssistantReads />
        <p className="max-w-prose text-sm text-text-secondary">{t(signIn ? "mcp.signIn" : "mcp.noSignIn")}</p>
        <div className="grid gap-1.5">
          <p className="text-sm font-medium">{t("mcp.address")}</p>
          <CopyField value={address} label={t("mcp.address")} />
        </div>
        {signIn && (
          <div className="grid gap-1.5">
            <p className="text-sm font-medium">{t("mcp.command")}</p>
            <CopyField value={`claude mcp add --transport http adtsunami ${address}`} label={t("mcp.command")} />
          </div>
        )}
        <div className="grid gap-1.5">
          <p className="text-sm font-medium">{t(signIn ? "mcp.commandKey" : "mcp.commandOnlyKey")}</p>
          <CopyField value={`claude mcp add --transport http adtsunami ${address} --header "Authorization: Bearer ${t("mcp.keyPlaceholder")}"`} label={t(signIn ? "mcp.commandKey" : "mcp.commandOnlyKey")} />
        </div>
      </section>

      {signIn && (
        <section aria-labelledby="assistants-title" className="grid gap-4 border-t border-border pt-5">
          <h3 id="assistants-title" className="text-sm font-medium">
            {t("assistants.title")}
          </h3>
          {assistants.length === 0 ? (
            <p className="text-sm text-text-secondary">{t("assistants.empty")}</p>
          ) : (
            <ul aria-labelledby="assistants-title" className="grid divide-y divide-border">
              {assistants.map((a) => {
                const who = { client: a.name, name: a.member };
                return (
                  <li key={a.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 py-3 first:pt-0">
                    <div className="grid min-w-0 gap-1 text-sm">
                      <span className="font-medium break-words">{t("assistants.named", who)}</span>
                      <p className="text-text-secondary">{reads("label")}</p>
                      <p className="text-xs text-muted-foreground">
                        {t("assistants.since", { date: format.dateTime(a.createdAt, { dateStyle: "medium" }) })}
                        {" · "}
                        {a.lastUsedAt ? t("lastUsed", { date: format.dateTime(a.lastUsedAt, { dateStyle: "medium", timeStyle: "short" }) }) : t("neverUsed")}
                      </p>
                      <AssistantLately of="signIn" widenedAt={a.widenedAt} conversationsRead={a.conversationsRead} />
                    </div>
                    <ConfirmRemove
                      size="sm"
                      label={t("assistants.disconnect")}
                      ariaLabel={t("assistants.disconnectNamed", who)}
                      title={t("assistants.disconnectTitle", who)}
                      body={t("assistants.disconnectBody")}
                      confirm={t("assistants.disconnect")}
                      onConfirm={async () => {
                        const result = await disconnectAssistantAction(a.id);
                        toast(result.ok ? { title: t("assistants.disconnected") } : { title: errorText(result.error), variant: "error" });
                      }}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}

      <form
        aria-labelledby="decode-title"
        className="grid gap-4 border-t border-border pt-5"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => {
            setError(undefined);
            setDecoded(null);
            const result = await decodeTokensAction(text);
            if (!result.ok) return setError(errorText(result.error));
            setDecoded({ text: result.text, unknown: result.unknown, same: result.text === text });
          });
        }}
      >
        <h3 id="decode-title" className="text-sm font-medium">
          {t("decode.title")}
        </h3>
        <Textarea id="decode-text" label={t("decode.label")} help={t("decode.help")} rows={4} required maxLength={20_000} value={text} onChange={(e) => setText(e.target.value)} autoComplete="off" />
        <div>
          <Button type="submit" variant="secondary" pending={pending}>
            {t("decode.submit")}
          </Button>
        </div>
        <FormMessage error={error} />
        <div role="status" className="grid gap-2 text-sm empty:hidden">
          {decoded && decoded.same && decoded.unknown === 0 && <p className="text-text-secondary">{t("decode.none")}</p>}
          {decoded && !decoded.same && (
            <>
              <p className="font-medium">{t("decode.result")}</p>
              <p className="glass-dense rounded-sm p-3 break-words whitespace-pre-wrap">{decoded.text}</p>
            </>
          )}
          {decoded && decoded.unknown > 0 && <p className="text-text-secondary">{t("decode.unknown", { count: decoded.unknown })}</p>}
        </div>
      </form>
    </>
  );
}
