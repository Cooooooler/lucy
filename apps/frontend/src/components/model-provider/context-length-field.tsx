import {
  CONTEXT_LENGTH_K_MAX,
  CONTEXT_LENGTH_K_MIN,
  CONTEXT_SLIDER_MARKS,
  CONTEXT_SLIDER_MAX,
  contextLengthKToSlider,
  sliderToContextLengthK,
} from '@/components/model-provider/context-length.ts';
import { InputNumber, Slider } from 'antd';
import { useState, type FC } from 'react';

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
}) => {
  // 拖动期间由本地位置驱动滑块，松手才把 k 提交给表单。k 是取整后的结果，反算回位置在对数
  // 刻度低端会差出十几格（1k→2k 要四十多格）：受控回写会让拇指「先贴住不动、过格后跳一格」，
  // 而且拖动时每一帧都在写 Form store 并跑一遍 required 校验。
  const [dragPosition, setDragPosition] = useState<number | null>(null);
  const position = dragPosition ?? contextLengthKToSlider(value);

  return (
    <div className="flex items-center gap-4">
      <Slider
        className="min-w-0 flex-1"
        min={0}
        max={CONTEXT_SLIDER_MAX}
        step={1}
        marks={CONTEXT_SLIDER_MARKS}
        value={position}
        onChange={(next) => setDragPosition(next as number)}
        onChangeComplete={(next) => {
          setDragPosition(null);
          onChange?.(sliderToContextLengthK(next as number));
        }}
        tooltip={{
          formatter: (next) => `${sliderToContextLengthK(next as number)}k`,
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
};
