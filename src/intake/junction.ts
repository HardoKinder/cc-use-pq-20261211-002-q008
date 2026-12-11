import { digit, label } from "../contracts/scalar.js";
import { Delimited, type SourceRange } from "./delimited.js";

/**
 * A complete junction observation delivered in a semicolon stream.
 *
 * Canonical record layout (the leading type follows the B/S/E convention):
 *   J ; junction id ; sequence ; observed minute ; received minute ;
 *   observer ; physical reference ; distance start ; distance end ; state
 *
 * The final record of a delivery may lack its terminator ("half a record").
 * Delimited reports it as a `tail` row with its byte span; it never reaches
 * the witness list, but the span is retained so the handover report can name
 * the incomplete delivery.
 */
export interface JunctionReceiptRow {
  span: SourceRange;
  junction: string;
  sequence: number;
  observed: number;
  delivered: number;
  observer: string;
  reference: string;
  from: number;
  to: number;
  state: "confirmed" | "obscured";
}

export interface JunctionStreamIssue {
  span: SourceRange;
  reason: string;
}

export interface JunctionStream {
  receipts: JunctionReceiptRow[];
  issues: JunctionStreamIssue[];
  bytes: number;
}

function decodeRow(cells: string[], span: SourceRange): JunctionReceiptRow {
  const values = cells[0] === "J" ? cells.slice(1) : cells;
  if (values.length !== 9) {
    throw new Error("unexpected junction record layout");
  }
  const [junction, sequence, observedText, deliveredText, observer, reference, start, stop, state] = values;
  if (state !== "confirmed" && state !== "obscured") {
    throw new Error("unknown junction observation disposition");
  }
  const observed = digit(observedText, "junction observed minute");
  const from = digit(start, "junction observation start");
  return {
    span,
    junction: label(junction, "junction identifier"),
    sequence: digit(sequence, "junction sequence", 1),
    observed,
    delivered: digit(deliveredText, "junction receipt minute", observed),
    observer: label(observer, "junction observer"),
    reference: label(reference, "physical reference"),
    from,
    to: digit(stop, "junction observation end", from + 1),
    state,
  };
}

/**
 * Parse a junction supplement byte stream. Chunking through the same Delimited
 * state machine as the sampling channels means quotes, CRLF, UTF-8 splits
 * and a dangling final half record are handled identically across byte cuts.
 */
export function parseJunctionStream(channel: string, bytes: Uint8Array, width = 8192): JunctionStream {
  const receipts: JunctionReceiptRow[] = [];
  const issues: JunctionStreamIssue[] = [];
  const parser = new Delimited(channel, row => {
    if ("error" in row) {
      issues.push({ span: row.span, reason: "format:" + row.error });
      return;
    }
    try {
      receipts.push(decodeRow(row.cells, row.span));
    } catch (error) {
      issues.push({ span: row.span, reason: error instanceof Error ? error.message : "invalid junction record" });
    }
  });
  for (let offset = 0; offset < bytes.length; offset += width) {
    parser.push(bytes.subarray(offset, Math.min(bytes.length, offset + width)));
  }
  parser.end();
  return { receipts, issues, bytes: bytes.length };
}
