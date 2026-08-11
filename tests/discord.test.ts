// tests/discord.test.ts
import { assertEquals } from "jsr:@std/assert/equals";
import { isOwnerCommand } from "../src/discord.ts";

Deno.test("isOwnerCommand marks owner-only commands", () => {
  assertEquals(isOwnerCommand("price"), true);
  assertEquals(isOwnerCommand("price-change"), true);
  assertEquals(isOwnerCommand("sync"), true);
  assertEquals(isOwnerCommand("bogus"), false);
});

Deno.test("isOwnerCommand leaves public commands open", () => {
  assertEquals(isOwnerCommand("listings"), false);
  assertEquals(isOwnerCommand("snapshot"), false);
  assertEquals(isOwnerCommand("bogus"), false);
});