function entry(entries, key) {
  if (entries && Object.hasOwn(entries, key)) return entries[key];
}

// Mirrors BlockRenderer variant resolution: an exact key wins, otherwise
// `base+feature` selects the base variant plus each registered feature.
// Unregistered features are skipped because the renderer skips them too.
export function variantEntries(mapping, variant) {
  const exact = entry(mapping.variants, variant);
  if (exact) return [exact];
  const [base, ...features] = String(variant).split("+");
  const featureEntries = features
    .map((feature) => entry(mapping.features, feature))
    .filter(Boolean);
  const main = entry(mapping.variants, base);
  if (main) return [main, ...featureEntries];
  if (mapping.groups?.length) return [...mapping.groups, ...featureEntries];
  return null;
}
