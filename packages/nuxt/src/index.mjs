import { defineEventHandler, fromWebHandler } from "h3";
import { createFrontend } from "@crosswindcss/cloud/frontend";

export function createCrosswind(options) {
  const { stylesheet, receive } = createFrontend(options);
  return {
    head: defineEventHandler(async () => ({ link: [await stylesheet()] })),
    notification: fromWebHandler(receive),
  };
}
