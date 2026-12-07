"use client";

import { useId, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { FormField } from "@/client/components/common/form-field";
import { SubmitButton } from "@/client/components/common/submit-button";
import { toUserMessage } from "@/client/lib/errors";
import { applyServerErrors } from "@/client/lib/form-errors";
import { useUpdateBusinessSettings } from "@/client/queries/settings.queries";
import {
  businessSettingsFields,
  type BusinessSettingsFields,
  type BusinessSettingsView,
} from "@/shared/schemas/settings.schema";

export function BusinessSettingsForm({
  view,
  workspaceName,
}: {
  view: BusinessSettingsView;
  workspaceName: string;
}) {
  const currencyId = useId();
  const form = useForm<BusinessSettingsFields>({
    resolver: zodResolver(businessSettingsFields),
    defaultValues: {
      businessName: view.settings?.businessName ?? workspaceName,
      defaultCurrency:
        businessSettingsFields.shape.defaultCurrency.safeParse(
          view.settings?.defaultCurrency,
        ).data ?? "INR",
      defaultTimezone: view.settings?.defaultTimezone ?? "Asia/Kolkata",
    },
  });
  const update = useUpdateBusinessSettings();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const errors = form.formState.errors;
  return (
    <form
      className="space-y-3"
      onSubmit={form.handleSubmit(async (fields) => {
        setError("");
        setNotice("");
        try {
          await update.mutateAsync({
            workspaceId: view.workspaceId,
            ...fields,
          });
          form.reset(fields);
          setNotice("Business settings saved.");
        } catch (failure) {
          applyServerErrors(form, failure);
          setError(toUserMessage(failure));
        }
      })}
    >
      <FormField
        label="Business name"
        autoComplete="organization"
        {...form.register("businessName")}
        error={errors.businessName?.message}
      />
      <div className="space-y-2">
        <label htmlFor={currencyId} className="block text-sm font-medium">
          Default currency
        </label>
        <select
          id={currencyId}
          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5"
          aria-invalid={Boolean(errors.defaultCurrency)}
          aria-describedby={
            errors.defaultCurrency ? `${currencyId}-error` : undefined
          }
          {...form.register("defaultCurrency")}
        >
          {businessSettingsFields.shape.defaultCurrency.options.map(
            (currency) => (
              <option key={currency} value={currency}>
                {currency}
              </option>
            ),
          )}
        </select>
        {errors.defaultCurrency && (
          <p className="text-sm text-red-700" id={`${currencyId}-error`}>
            {errors.defaultCurrency.message}
          </p>
        )}
      </div>
      <FormField
        label="Default timezone"
        {...form.register("defaultTimezone")}
        error={errors.defaultTimezone?.message}
      />
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <SubmitButton pending={update.isPending}>
        Save business settings
      </SubmitButton>
    </form>
  );
}
