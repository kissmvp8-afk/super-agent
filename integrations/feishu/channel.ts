// Derived from agent-autoloop 22312e16419fc9f542a58044cfbb76f4aec80623.
// Copyright (c) 2026 数字生命卡兹克. MIT; see LICENSE.
// Local change: optional ask text reply; no transport or listener replacement.
// Feishu (Lark), through the official lark-cli: it holds the app's credentials and the long connection that brings
// clicks back, so this machine needs no public address. Only one listener can hold an app's card clicks, so run this in
// one place.
//   "channels": { "feishu": { "key": "…", "user": "ou_xxx" } } in config.json
//   "channels": { "feishu": { "name": "飞书", "answerers": ["ou_xxx"] } } in rules.json: who may answer.
import { execFile, spawn } from "node:child_process";
import readline from "node:readline";
import type { Card, ChannelContext } from "../../host/channels.ts";

/** Feishu sends these values as JSON in a string, which may be empty. */
function safeJson(text: unknown): any {
  if (typeof text !== "string" || !text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function outcomeOf(card: Card) {
  const chosen = card.choice === null ? card.answer : card.options[card.choice];
  if (card.state === "decided") return `你选了「${chosen}」，已记录，等待处理。`;
  if (card.state === "done") return `你选了「${chosen}」。${card.result ? `已执行：${card.result}` : "已执行。"}`;
  if (card.state === "closed" && card.kind === "ask") return `不用决定了：${card.result ?? ""}`;
  return card.state === "closed" && card.result ? card.result : null;
}

/** One card, as it looks now: the options while it's open, what became of it after. */
export function render(card: Card) {
  const outcome = outcomeOf(card);
  // Each option is a block across the card, its words wrapping: buttons in a row, one line high, cut long options off.
  const option = (label: string, index: number) => ({
    tag: "interactive_container",
    width: "fill",
    has_border: true,
    border_color: index === card.recommend ? "blue" : "grey",
    corner_radius: "8px",
    padding: "8px 12px 8px 12px",
    behaviors: [{ type: "callback", value: { card: card.id, choice: index } }],
    elements: [{ tag: "div", text: { tag: "plain_text", content: label } }],
  });
  const afterwards = outcome ? [{ tag: "markdown", content: `**${outcome}**` }] : [];
  const noteSaid =
    card.kind === "notice" && card.answer
      ? [{ tag: "div", text: { tag: "plain_text", content: `处理说明：${card.answer}` } }]
      : [];
  const noteForm =
    card.kind === "notice"
      ? [
          {
            tag: "form",
            name: "handling_note",
            elements: [
              {
                tag: "input",
                name: "note",
                input_type: "multiline_text",
                rows: 2,
                auto_resize: true,
                max_length: 1000,
                label: { tag: "plain_text", content: "处理说明（可不填）" },
                label_position: "top",
                placeholder: { tag: "plain_text", content: "比如：已回复他视频下周发；或：群发广告，不用管" },
              },
              {
                tag: "button",
                name: `handling_note_submit_${card.id}`,
                form_action_type: "submit",
                type: "primary",
                text: { tag: "plain_text", content: "记录并结案" },
              },
            ],
          },
        ]
      : [];
  const replyForm = card.kind === "ask" ? [{
    tag: "form",
    name: "ask_reply",
    elements: [
      { tag: "input", name: "reply", input_type: "multiline_text",
        rows: 3, auto_resize: true, max_length: 4000,
        label: { tag: "plain_text", content: "其他意见或具体细节" },
        label_position: "top",
        placeholder: { tag: "plain_text", content: "原文提交给中台，不自动作为批准执行" } },
      { tag: "button", name: `ask_reply_submit_${card.id}`,
        form_action_type: "submit", type: "primary",
        text: { tag: "plain_text", content: "提交文字回复" } },
    ],
  }] : [];
  return {
    schema: "2.0",
    config: { update_multi: true, enable_forward: false },
    header: {
      title: { tag: "plain_text", content: card.title },
      template: card.state === "open" ? "blue" : card.state === "closed" ? "grey" : "green",
    },
    body: {
      elements: [
        ...(card.text ? [{ tag: "markdown", content: card.text }] : []),
        ...(card.state === "open" ? [...noteForm, ...card.options.map(option), ...replyForm] : [...afterwards, ...noteSaid]),
      ],
    },
  };
}

export default async function feishu({ hub, options, log, signal }: ChannelContext) {
  const program = (options.lark as string | undefined) ?? "lark-cli";
  const lark = async (args: string[], input: string) => {
    const printed = await new Promise<string>((resolve, reject) => {
      const child = execFile(program, args, { encoding: "utf8", timeout: 60_000, signal }, (error, stdout) =>
        error ? reject(error) : resolve(stdout),
      );
      child.stdin!.on("error", reject);
      child.stdin!.end(input);
    });
    const out = JSON.parse(printed);
    if (out.ok === false || out.error) {
      throw new Error(`lark-cli ${args.slice(0, 3).join(" ")}: ${JSON.stringify(out.error ?? out).slice(0, 300)}`);
    }
    return out;
  };
  const owner = (options.user as string | undefined) ?? (await lark(["auth", "status"], "")).identities?.user?.openId;
  if (!owner) throw new Error("飞书通道要在 config.json 写 user，或者先 lark-cli auth login");

  const updateMessage = (ref: string, content: string) =>
    lark(["im", "messages", "patch", "--message-id", ref, "--as", "bot", "--data", "-"], JSON.stringify({ content }));

  async function sendMessage(cardId: number, content: string) {
    const target = ["--user-id", owner, "--as", "bot", "--msg-type", "interactive"];
    // The key is the card alone, not its version: a report that got lost must not make a second message.
    const once = ["--idempotency-key", `agent-autoloop-card-${cardId}`];
    return (await lark(["im", "+messages-send", ...target, ...once, "--content", "-"], content)).data
      .message_id as string;
  }

  async function deliver() {
    while (!signal.aborted) {
      let card: Card | null;
      try {
        ({ card } = await hub.nextCard(50));
      } catch (error) {
        log(`couldn't reach the hub: ${error}`);
        await new Promise((resolve) => setTimeout(resolve, 10_000));
        continue;
      }
      if (!card) continue;
      try {
        const content = JSON.stringify(render(card));
        let ref = card.ref;
        if (ref) await updateMessage(ref, content);
        else ref = await sendMessage(card.id, content);
        await hub.delivered(card.id, card.version, ref);
      } catch (error) {
        log(`card ${card.id} not sent: ${error}`);
        await hub.failed(card.id, card.version, String(error)).catch(() => {});
      }
    }
  }

  /** Hub authentication, answerer whitelist and delivered ref checks remain mandatory. */
  async function clicked(line: string) {
    const sent = await submitClick(line, hub);
    if (sent) log(`card ${sent.card}: ${sent.changed ? "counted" : "already settled"}`);
  }

  async function listen() {
    while (!signal.aborted) {
      // stdin stays open: lark-cli ends an unbounded consume when its stdin closes.
      const consume = spawn(program, ["event", "consume", "card.action.trigger", "--as", "bot"], {
        stdio: ["pipe", "pipe", "pipe"],
      });
      // Unheard, this would end the whole hub. A process that never started still closes, which starts it again below.
      consume.on("error", (error) => log(`the click listener couldn't run: ${error}`));
      const stop = () => consume.kill();
      signal.addEventListener("abort", stop);
      readline.createInterface({ input: consume.stderr }).on("line", (line) => log(line));
      readline
        .createInterface({ input: consume.stdout })
        .on("line", (line) => void clicked(line).catch((error) => log(`click not handled: ${error}`)));
      await new Promise((resolve) => consume.on("close", resolve));
      signal.removeEventListener("abort", stop);
      if (!signal.aborted) {
        log("the click listener stopped; starting it again in 10 seconds");
        await new Promise((resolve) => setTimeout(resolve, 10_000));
      }
    }
  }

  await Promise.all([deliver(), listen()]);
}


type AnswerBody = { choice?: number; by: string; ref: string; text?: string };

/** Parse CLI callback data only. This is not authentication or authorization. */
export function parseClick(line: string): { card: number; body: AnswerBody } | null {
  const event = safeJson(line);
  if (!event || typeof event !== "object" || Array.isArray(event)) return null;
  // CLI may omit these fields or emit null/empty string. Anything else must
  // be a JSON object string, never silently treated as a missing value.
  const decodeObject = (raw: unknown): { valid: boolean; value: any } => {
    if (raw === undefined || raw === null || raw === "") return { valid: true, value: null };
    if (typeof raw !== "string") return { valid: false, value: null };
    const value = safeJson(raw);
    return { valid: !!value && typeof value === "object" && !Array.isArray(value), value };
  };
  const formField = decodeObject(event.form_value);
  const actionField = decodeObject(event.action_value);
  if (!formField.valid || !actionField.valid) return null;
  const form = formField.value;
  const value = actionField.value;
  const named = /^(handling_note|ask_reply)_submit_([1-9][0-9]*)$/.exec(String(event.action_name ?? ""));
  const valueCard = value?.card;
  const card = named ? Number(named[2]) : valueCard;
  if (!Number.isSafeInteger(card) || card < 1) return null;
  if (named && valueCard !== undefined && valueCard !== card) return null;
  const validIdentity = (v: unknown): v is string =>
    typeof v === "string" && !!v.trim() && [...v].length <= 500;
  if (!validIdentity(event.operator_id) || !validIdentity(event.message_id)) return null;
  const body: AnswerBody = { by: event.operator_id, ref: event.message_id };
  if (named) {
    if (!form || typeof form !== "object" || Array.isArray(form)) return null;
    // Form names define separate semantics: never infer approval from text.
    if (named[1] === "ask_reply") {
      if (typeof form.reply !== "string" || !form.reply.trim() || [...form.reply].length > 4000) return null;
      if (value?.choice !== undefined) return null;
      body.text = form.reply; // exact original text, no trimming or interpretation
    } else {
      if (value?.choice !== undefined && value.choice !== 0) return null;
      if (form.note !== undefined && (typeof form.note !== "string" || [...form.note].length > 1000)) return null;
      body.choice = 0;
      if (form.note !== undefined) body.text = form.note;
    }
  } else {
    if (!Number.isSafeInteger(value?.choice) || value.choice < 0) return null;
    body.choice = value.choice; // original option buttons remain unchanged
  }
  return { card, body };
}

/** No optimistic card state, local dedupe, or retries on timeout/unknown outcome.
 * Hub checks the sent message ref/card and owns first-answer-wins semantics. */
export async function submitClick(line: string, hub: Pick<ChannelContext["hub"], "answer">) {
  const parsed = parseClick(line);
  if (!parsed) return null;
  const answer = await hub.answer(parsed.card, parsed.body);
  return { card: parsed.card, changed: answer.changed };
}
