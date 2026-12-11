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
 * `boundary` is the other common name for the 界点 (boundary point) verdict;
 * it is the same implementation as `junction`.
 */
export const boundary = junction;
export const boundaryAt = junctionAt;
export const issueBoundary = issueJunction;
export const issueBoundaryAt = issueJunctionAt;
export const saveBoundary = saveJunction;
export const verifyBoundary = verifyJunction;
export const verifyBoundaryAt = verifyJunctionAt;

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
