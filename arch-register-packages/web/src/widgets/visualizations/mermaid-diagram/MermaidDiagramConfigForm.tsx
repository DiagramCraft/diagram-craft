import { TextArea } from '@diagram-craft/app-components/TextArea';
import { FormGroup } from '../../../components/FormGroup';
import type { ConfigFormProps } from '../../shared/types';
import type { MermaidDiagramConfig } from './types';

export const MermaidDiagramConfigForm = ({
  config,
  onChange
}: ConfigFormProps<MermaidDiagramConfig>) => (
  <FormGroup label="Mermaid source" variant="simple">
    <TextArea
      value={config.source}
      onChange={value => onChange({ ...config, source: value ?? '' })}
      placeholder={'graph TD\n  A --> B'}
      rows={14}
      style={{ width: '100%', fontFamily: 'monospace' }}
    />
  </FormGroup>
);
