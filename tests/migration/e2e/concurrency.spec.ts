import { test, expect } from "@playwright/test";

test("concurrent unauthenticated invite attempts are denied by the route", async ({
  request,
}) => {
  const responses = await Promise.all(
    [1, 2].map(() =>
      request.post("/api/v1/invites/accept", {
        headers: { origin: "http://localhost:3107" },
        data: { code: "c".repeat(64) },
      }),
    ),
  );
  expect(responses.map((response) => response.status())).toEqual([401, 401]);
});
