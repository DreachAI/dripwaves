import { pageArticles as articles } from "./articles.ts";
import { pageMembers as members } from "./members.ts";
import { pageMessages as messages } from "./messages.ts";
import type { Article, Member, Message, Page, PageRequest } from "./model.ts";
export type { Article, Member, Message, Page, PageRequest } from "./model.ts";

export function pageArticles(data: readonly Article[], request: PageRequest): Page<Article> {
  return articles(data, request);
}
export function pageMembers(data: readonly Member[], request: PageRequest): Page<Member> {
  return members(data, request);
}
export function pageMessages(data: readonly Message[], request: PageRequest): Page<Message> {
  return messages(data, request);
}
