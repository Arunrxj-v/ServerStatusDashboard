export const MACHINE_DISPLAY_NAMES: Record<string, string> = {
  'home-server': 'Home Server',
  'hp-laptop': 'HP Laptop',
};

export function machineDisplayName(nodeId: string, hostname: string | null | undefined): string {
  return MACHINE_DISPLAY_NAMES[nodeId] || hostname || nodeId;
}

export function machineHostname(nodeId: string, hostname: string | null | undefined): string {
  return hostname || nodeId;
}
