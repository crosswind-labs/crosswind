import type { EventHandler, EventHandlerRequest } from "h3";
import type { FrontendOptions, Stylesheet } from "@crosswindcss/cloud/frontend";
export type { FrontendOptions } from "@crosswindcss/cloud/frontend";
export function createCrosswind(options: FrontendOptions): {
  head: EventHandler<EventHandlerRequest, Promise<{ link: Stylesheet[] }>>;
  notification: EventHandler<EventHandlerRequest, Promise<Response>>;
};
