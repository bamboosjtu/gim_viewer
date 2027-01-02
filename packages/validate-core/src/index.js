export { default as profiles } from "../catalog/v1/profiles.json" with { type: "json" };
export {
  evaluatePresence,
  presenceTargetTypes,
  isKnownEntityType,
} from "./presence.js";
export const evaluatorVersion = "1.0.3";
