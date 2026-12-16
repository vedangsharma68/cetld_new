"use client";

import { useState } from "react";
import { useCustomers } from "@/client/queries/customers.queries";
import { FormField } from "@/client/components/common/form-field";

export function InvoiceCustomerField({
  workspaceId,
  value,
  suggestedName = "",
  onChange,
  error,
}: {
  workspaceId: string;
  value: string | null;
  suggestedName?: string;
  onChange: (customerId: string | null) => void;
  error?: string;
}) {
  const [manualSearch, setManualSearch] = useState<string | null>(null);
  const search = manualSearch ?? (value ? "" : suggestedName.slice(0, 100));
  const [selectedName, setSelectedName] = useState("");
  const customers = useCustomers({
    workspaceId,
    page: 1,
    pageSize: 25,
    search: search.trim(),
    sort: "name",
    direction: "asc",
  });
  const choices = customers.data?.data ?? [];
  return (
    <div className="space-y-2 md:col-span-3">
      <FormField
        label="Find a customer"
        value={search}
        maxLength={100}
        onChange={(event) => setManualSearch(event.target.value)}
      />
      <label className="block text-sm font-medium">
        Customer
        <select
          aria-label="Customer"
          aria-invalid={Boolean(error)}
          className="mt-2 w-full rounded border p-3"
          value={value ?? ""}
          onChange={(event) => {
            const id = event.target.value;
            setSelectedName(
              choices.find((choice) => choice.id === id)?.name ?? "",
            );
            onChange(id || null);
          }}
        >
          <option value="">Unlinked draft</option>
          {value && !choices.some((choice) => choice.id === value) && (
            <option value={value}>{selectedName}</option>
          )}
          {choices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.name}
            </option>
          ))}
        </select>
      </label>
      {customers.isError && (
        <p role="alert">Could not load customers for this business.</p>
      )}
      {(customers.data?.meta.total ?? 0) > choices.length && (
        <p className="text-sm text-slate-600">
          Search by name to find more customers.
        </p>
      )}
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
