import {
  CONTEXT_LENGTH_K_MAX,
  CONTEXT_LENGTH_K_MIN,
  CONTEXT_SLIDER_MARKS,
  CONTEXT_SLIDER_MAX,
  contextLengthKToSlider,
  sliderToContextLengthK,
} from '@/components/model-provider/context-length.ts';
import { InputNumber, Slider } from 'antd';
import type { FC } from 'react';

type ContextLengthFieldProps = {
  /** 由 Form.Item 注入：只转交给输入框，滑块不能再带同一个 id（否则 label 会指到两个控件） */
  id?: string;
  value?: number;
  onChange?: (value: number | null) => void;
};

/**
 * 上下文长度录入：拖动滑块速选，输入框填具体整数 k。
 *
 * 两者共同绑定同一个表单值，且都是整数 k（UI 不出现小数）；输入框用于滑块够不到的
 * 具体值（如 200k），滑块用于「大概多少」的直觉。
 */
export const ContextLengthField: FC<ContextLengthFieldProps> = ({
  id,
  value,
  onChange,
}) => (
  <div className="flex items-center gap-4">
    <Slider
      className="min-w-0 flex-1"
      min={0}
      max={CONTEXT_SLIDER_MAX}
      step={1}
      marks={CONTEXT_SLIDER_MARKS}
      value={contextLengthKToSlider(value)}
      onChange={(position) =>
        onChange?.(sliderToContextLengthK(position as number))
      }
      tooltip={{
        formatter: (position) =>
          `${sliderToContextLengthK(position as number)}k`,
      }}
    />
    <InputNumber
      id={id}
      className="w-28 shrink-0"
      // 整数 k：契约下界是 0.001k（1 token），UI 不再提供小数，故从 1k 起
      min={Math.max(1, CONTEXT_LENGTH_K_MIN)}
      max={CONTEXT_LENGTH_K_MAX}
      step={1}
      precision={0}
      value={value}
      onChange={onChange}
    />
  </div>
);
