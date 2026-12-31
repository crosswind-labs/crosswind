import { createFrontend } from "@crosswindcss/cloud/frontend";

export function createCrosswind(options) {
  const { stylesheet, receive } = createFrontend(options);
  return { stylesheet, POST: ({ request }) => receive(request) };
}
