/** How the rail's hover slides between rows; the ⌘K palette's too. */
export const RAIL_SPRING = {
  type: "spring",
  stiffness: 900,
  damping: 50,
  mass: 0.4,
} as const;
