import { createServer } from "node:http";

const emails = {
  user_fixture_owner: "owner@example.test",
  user_fixture_foreign: "foreign@example.test",
  user_fixture_history_member: "history-member@example.test",
  user_fixture_banned: "banned@example.test",
  user_fixture_new_signup: "self-service@example.test",
  user_fixture_invoice_overview: "invoice-overview@example.test",
};

createServer((request, response) => {
  if (request.url === "/health") {
    response.writeHead(200).end();
    return;
  }

  const userId = /^\/v1\/users\/(\w+)$/.exec(request.url)?.[1];
  const email = userId && Object.hasOwn(emails, userId) ? emails[userId] : null;
  if (request.method !== "GET" || !email) {
    response.writeHead(404, { "Content-Type": "application/json" }).end(
      JSON.stringify({
        errors: [
          { code: "resource_not_found", message: "Fixture user not found" },
        ],
      }),
    );
    return;
  }

  response.writeHead(200, { "Content-Type": "application/json" }).end(
    JSON.stringify({
      object: "user",
      id: userId,
      banned: userId === "user_fixture_banned",
      locked: false,
      deprovisioned: false,
      updated_at: 1,
      primary_email_address_id: "idn_fixture",
      email_addresses: [
        {
          id: "idn_fixture",
          email_address: email,
          linked_to: [],
          verification: { status: "verified" },
        },
      ],
    }),
  );
}).listen(3108, "127.0.0.1");
