import {
  issueJunction,
  issueJunctionAt,
  junction,
  junctionAt,
  saveJunction,
  verifyJunction,
  verifyJunctionAt,
  type JunctionEnvelope,
  type JunctionOptions,
  type JunctionReport,
} from "./junction.js";

/**
 * Alternative workbench vocabulary for the same handover-boundary judgment.
 * The domain brief speaks of 交接界点 (handover junction points); the primary
 * module is named `junction` to match the coverage vocabulary.
 */
export const handover = junction;
export const handoverAt = junctionAt;
export const issueHandover = issueJunction;
export const saveHandover = saveJunction;
export const verifyHandover = verifyJunction;
export const issueHandoverAt = issueJunctionAt;
export const verifyHandoverAt = verifyJunctionAt;

export {
  issueJunction,
  issueJunctionAt,
  junction,
  junctionAt,
  saveJunction,
  verifyJunction,
  verifyJunctionAt,
};
export type { JunctionEnvelope, JunctionOptions, JunctionReport };
