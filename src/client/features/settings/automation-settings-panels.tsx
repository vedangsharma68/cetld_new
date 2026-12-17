"use client";

import { useRef, useState, type FormEvent } from "react";
import { QueryBoundary } from "@/client/components/common/query-boundary";
import { toUserMessage } from "@/client/lib/errors";
import {
  useAutomationSettings,
  useUpdateAutomationSettings,
} from "@/client/queries/settings.queries";
import {
  followUpSettingsSchema,
  ownerReplySettingsSchema,
  type FollowUpSettings,
  type OwnerReplySettings,
  type AutomationSettingsUpdate,
} from "@/shared/schemas/automation-settings.schema";
import { OWNER_BOT_LANGUAGE_OPTIONS } from "../../../../automation/whatsapp/bot-preferences.mjs";
import {
  insertReminderToken,
  REMINDER_TOKENS,
} from "../../../../followup-preferences-ui.mjs";

const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const suggestedFollowUp = {
  tone: "professional",
  templateButtons: false,
  firstReminderDays: 3,
  cadenceDays: 3,
  maxReminders: 3,
  allowedWeekdays: [0, 1, 2, 3, 4, 5, 6],
  contactStart: "08:00",
  contactEnd: "21:00",
  escalation: "manual_review",
  pauseOnReply: true,
  stopOnPayment: true,
  dailySummary: false,
  reminderTemplate: "",
} satisfies FollowUpSettings;

export function AutomationSettingsPanels({
  workspaceId,
  owned,
}: {
  workspaceId: string;
  owned: boolean;
}) {
  const query = useAutomationSettings(owned ? workspaceId : "");
  return (
    <>
      <section
        className="panel"
        id="follow-up-preferences"
        aria-labelledby="follow-up-title"
      >
        <div className="panel-head">
          <div>
            <h2 id="follow-up-title">Follow-up preferences</h2>
            <p>
              Choose how and when your business follows up. Enable customer
              delivery separately.
            </p>
          </div>
        </div>
        {owned ? (
          <QueryBoundary query={query}>
            {(view) => (
              <FollowUpForm
                key={workspaceId}
                workspaceId={workspaceId}
                value={view.followUp}
                timezone={view.timezone}
                businessNamed={view.businessNamed}
              />
            )}
          </QueryBoundary>
        ) : (
          <p className="panel-body muted">
            Follow-up settings are available to the business owner.
          </p>
        )}
      </section>
      <section
        className="panel"
        id="owner-whatsapp"
        aria-labelledby="owner-whatsapp-title"
      >
        <div className="panel-head">
          <div>
            <h2 id="owner-whatsapp-title">WhatsApp &amp; assistant</h2>
            <p>Manage how your assistant replies to you.</p>
          </div>
        </div>
        {owned ? (
          <QueryBoundary query={query}>
            {(view) => (
              <OwnerReplyForm
                key={workspaceId}
                workspaceId={workspaceId}
                value={view.ownerReply}
                numberOnFile={view.ownerNumberOnFile}
              />
            )}
          </QueryBoundary>
        ) : (
          <p className="panel-body muted">
            Owner assistant settings are available to the business owner.
          </p>
        )}
      </section>
    </>
  );
}

function useSaveAutomation() {
  const mutation = useUpdateAutomationSettings();
  const [feedback, setFeedback] = useState<{ error?: string; status?: string }>(
    {},
  );
  async function save(input: AutomationSettingsUpdate) {
    setFeedback({});
    try {
      const result = await mutation.mutateAsync(input);
      setFeedback({
        status:
          input.kind === "ownerReply"
            ? "Assistant preferences saved."
            : result.mayStillArrive
              ? "Follow-up preferences saved. A reminder already in progress may still arrive."
              : "Follow-up preferences saved.",
      });
    } catch (error) {
      setFeedback({ error: toUserMessage(error) });
    }
  }
  return {
    ...feedback,
    pending: mutation.isPending,
    save,
    report: (error: string) => setFeedback({ error }),
  };
}

function FollowUpForm({
  workspaceId,
  value,
  timezone,
  businessNamed,
}: {
  workspaceId: string;
  value: FollowUpSettings | null;
  timezone: string;
  businessNamed: boolean;
}) {
  const p = value ?? suggestedFollowUp;
  const template = useRef<HTMLTextAreaElement>(null);
  const feedback = useSaveAutomation();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const result = followUpSettingsSchema.safeParse({
      tone: data.get("tone"),
      templateButtons: data.has("templateButtons"),
      firstReminderDays: Number(data.get("firstReminderDays")),
      cadenceDays: Number(data.get("cadenceDays")),
      maxReminders: Number(data.get("maxReminders")),
      allowedWeekdays: data.getAll("weekday").map(Number),
      contactStart: data.get("contactStart"),
      contactEnd: data.get("contactEnd"),
      escalation: data.get("escalation"),
      pauseOnReply: data.has("pauseOnReply"),
      stopOnPayment: true,
      dailySummary: data.has("dailySummary"),
      reminderTemplate: data.get("reminderTemplate"),
    });
    if (result.success)
      void feedback.save({
        workspaceId,
        kind: "followUp",
        settings: result.data,
      });
    else
      feedback.report(
        result.error.issues[0]?.message ?? "Review the follow-up preferences.",
      );
  }
  return (
    <form
      className="panel-body settings-fields follow-up-form"
      onSubmit={submit}
    >
      {!value && (
        <p className="notice">
          Review and save the suggested defaults to replace the imported
          preferences.
        </p>
      )}
      {!businessNamed && (
        <p className="notice">
          Save a business name before configuring reminders.
        </p>
      )}
      <fieldset className="preference-group">
        <legend>Message style</legend>
        <label className="field">
          Default tone
          <select name="tone" defaultValue={p.tone}>
            <option value="professional">Professional</option>
            <option value="gentle">Gentle</option>
            <option value="relaxed">Relaxed</option>
            <option value="firm">Firm</option>
          </select>
        </label>
        <label className="setting-row">
          <span>Use the approved WhatsApp template with reply buttons</span>
          <input
            type="checkbox"
            name="templateButtons"
            defaultChecked={p.templateButtons}
          />
        </label>
        <div className="field follow-up-template-field">
          <label htmlFor="customer-reminder-template">
            Customer reminder template
          </label>
          <textarea
            id="customer-reminder-template"
            name="reminderTemplate"
            maxLength={1000}
            rows={5}
            ref={template}
            defaultValue={p.reminderTemplate}
          />
          <span
            className="template-tokens"
            role="group"
            aria-label="Insert reminder token"
          >
            {REMINDER_TOKENS.map((token) => (
              <button
                type="button"
                className="btn small"
                key={token}
                aria-label={`Insert ${token}`}
                onClick={() => insertReminderToken(template.current, token)}
              >
                {token}
              </button>
            ))}
          </span>
          <small className="settings-hint">
            Custom wording needs review before delivery. Edits pause existing
            approvals.
          </small>
        </div>
      </fieldset>
      <fieldset className="preference-group">
        <legend>Schedule</legend>
        <div className="two-cols">
          <label className="field">
            First reminder, days after due
            <input
              type="number"
              name="firstReminderDays"
              min={0}
              max={90}
              defaultValue={p.firstReminderDays}
              required
            />
          </label>
          <label className="field">
            Cadence, days between reminders
            <input
              type="number"
              name="cadenceDays"
              min={1}
              max={90}
              defaultValue={p.cadenceDays}
              required
            />
          </label>
        </div>
        <label className="field">
          Maximum reminders
          <input
            type="number"
            name="maxReminders"
            min={1}
            max={20}
            defaultValue={p.maxReminders}
            required
          />
        </label>
        <fieldset className="field">
          <legend>Contact days</legend>
          <div className="row">
            {weekdays.map((day, index) => (
              <label key={day}>
                <input
                  type="checkbox"
                  name="weekday"
                  value={index}
                  defaultChecked={p.allowedWeekdays.includes(index)}
                />{" "}
                {day}
              </label>
            ))}
          </div>
        </fieldset>
        <p className="settings-hint">
          Business timezone: {timezone}. Sends start at the opening time and
          stop before the closing time.
        </p>
        <div className="two-cols">
          <label className="field">
            Contact start
            <input
              type="time"
              name="contactStart"
              defaultValue={p.contactStart}
              required
            />
          </label>
          <label className="field">
            Contact end
            <input
              type="time"
              name="contactEnd"
              defaultValue={p.contactEnd}
              required
            />
          </label>
        </div>
      </fieldset>
      <fieldset className="preference-group">
        <legend>Stops &amp; review</legend>
        <label className="field">
          After maximum reminders
          <select name="escalation" defaultValue={p.escalation}>
            <option value="manual_review">
              Pause and request manual review
            </option>
            <option value="pause">Pause</option>
          </select>
        </label>
        <label className="setting-row">
          <span>Pause when the customer replies</span>
          <input
            type="checkbox"
            name="pauseOnReply"
            defaultChecked={p.pauseOnReply}
          />
        </label>
        <label className="setting-row">
          <span>Always stop when the invoice is paid</span>
          <input
            type="checkbox"
            checked
            disabled
            aria-label="Paid invoices always stop reminders"
          />
        </label>
        <label className="setting-row">
          <span>Daily summary in dashboard</span>
          <input
            type="checkbox"
            name="dailySummary"
            defaultChecked={p.dailySummary}
          />
        </label>
      </fieldset>
      <div className="settings-form-actions">
        {feedback.error && (
          <div className="error" role="alert">
            {feedback.error}
          </div>
        )}
        {feedback.status && <p role="status">{feedback.status}</p>}
        <button
          className="btn primary"
          type="submit"
          disabled={feedback.pending || !businessNamed}
        >
          Save follow-up preferences
        </button>
      </div>
    </form>
  );
}

function OwnerReplyForm({
  workspaceId,
  value,
  numberOnFile,
}: {
  workspaceId: string;
  value: OwnerReplySettings;
  numberOnFile: boolean;
}) {
  const feedback = useSaveAutomation();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const result = ownerReplySettingsSchema.safeParse(
      Object.fromEntries(new FormData(event.currentTarget)),
    );
    if (result.success)
      void feedback.save({
        workspaceId,
        kind: "ownerReply",
        settings: result.data,
      });
    else
      feedback.report(
        result.error.issues[0]?.message ?? "Review the assistant preferences.",
      );
  }
  return (
    <div className="panel-body">
      <div className="owner-whatsapp-status">
        <strong>
          {numberOnFile ? "Owner number on file" : "No owner number on file"}
        </strong>
        <p className="muted">
          Number verification and connection changes are unavailable in this
          preview.
        </p>
      </div>
      <section
        className="owner-bot-preferences"
        aria-labelledby="owner-bot-preferences-title"
      >
        <div className="owner-bot-preferences-heading">
          <div>
            <span className="eyebrow">Your assistant</span>
            <h3 id="owner-bot-preferences-title">
              Owner assistant preferences
            </h3>
            <p>Choose a reply style for the owner conversation.</p>
          </div>
        </div>
        <form className="settings-fields" onSubmit={submit}>
          <div className="owner-bot-grid">
            <label className="field">
              Assistant name
              <input
                name="assistantName"
                defaultValue={value.assistantName}
                maxLength={50}
                required
              />
            </label>
            <label className="field">
              Confirmation style
              <select
                name="confirmationMode"
                defaultValue={value.confirmationMode}
              >
                <option value="direct">Direct replies</option>
                <option value="buttons">Confirmation buttons</option>
              </select>
            </label>
          </div>
          <details className="reply-style-disclosure">
            <summary>Reply style</summary>
            <div className="owner-bot-grid reply-style-fields">
              <label className="field">
                Tone
                <select name="tone" defaultValue={value.tone}>
                  <option value="concise">Concise</option>
                  <option value="friendly">Friendly</option>
                  <option value="formal">Formal</option>
                </select>
              </label>
              <label className="field">
                Reply language
                <select name="language" defaultValue={value.language}>
                  {OWNER_BOT_LANGUAGE_OPTIONS.map(({ value: key, label }) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                Reply length
                <select name="replyLength" defaultValue={value.replyLength}>
                  <option value="short">Short</option>
                  <option value="balanced">Balanced</option>
                  <option value="detailed">Detailed</option>
                </select>
              </label>
              <label className="field">
                Service reply signature
                <input
                  name="serviceReplySignature"
                  maxLength={120}
                  defaultValue={value.serviceReplySignature}
                />
              </label>
              <label className="field">
                Custom instruction
                <textarea
                  name="customInstruction"
                  maxLength={500}
                  defaultValue={value.customInstruction}
                />
              </label>
            </div>
          </details>
          {feedback.error && (
            <div className="error" role="alert">
              {feedback.error}
            </div>
          )}
          {feedback.status && <p role="status">{feedback.status}</p>}
          <button
            className="btn primary"
            type="submit"
            disabled={feedback.pending}
          >
            Save assistant preferences
          </button>
        </form>
      </section>
    </div>
  );
}
