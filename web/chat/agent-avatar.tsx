import {createContext,useContext} from 'react';
import {roppoAppearanceForId, workerSkins, type RoppoSkin as RoppoAppearance} from '../../src/roppo-palette.ts';
import router from '../../src/ui/assets/agents/router.webp';
import sage from '../../src/ui/assets/agents/worker-sage.webp';
import blue from '../../src/ui/assets/agents/worker-blue.webp';
import clay from '../../src/ui/assets/agents/worker-clay.webp';
import stone from '../../src/ui/assets/agents/worker-stone.webp';
import './agent-avatar.css';

export const teamName = (label: string) => (label.replace(/(?:^Router$| · Router$)/, '').trim() || 'Roppo')

const appearances: Partial<Record<RoppoAppearance, string>> = {classic:router, sage, blue, clay, stone};
export const RoppoAppearanceContext = createContext<RoppoAppearance>('classic');
export const roppoSkin = {classic:undefined,sage:0,blue:1,clay:2,stone:3,
  berry:'berry', citrus:'citrus', honey:'honey', lagoon:'lagoon', cobalt:'cobalt', iris:'iris', blush:'blush'} as const;

export function AgentAvatar({id = 'router', kind = 'router', size = 32, variant}: {
  id?: string;
  kind?: 'router' | 'worker';
  size?: number;
  variant?: number;
}) {
  const routerSkin = useContext(RoppoAppearanceContext);
  const appearance = kind === 'router' ? routerSkin :
    (variant === undefined ? undefined : workerSkins[variant % workerSkins.length]) ?? roppoAppearanceForId(id);
  return <img className="agent-portrait" data-agent-id={id} data-kind={kind}
    data-appearance={appearance}
    data-skin={!appearances[appearance] ? appearance : undefined}
    src={appearances[appearance] ?? router} alt="" aria-hidden="true"
    width={size} height={size} draggable={false} />;
}
