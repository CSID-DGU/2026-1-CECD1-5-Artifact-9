import React from "react";

/**
 * 데모 체험 가이드가 화면에서 이 요소를 찾을 때 쓰는 표식(demo/guideActions.ts).
 * DOM 에 data-demo-id(무엇) · data-demo-key(목록의 어느 것) 속성으로만 남는다 — 화면 동작과 모양은 그대로다.
 * 버튼 글자나 CSS 클래스로 찾으면 문구·모양을 고칠 때마다 안내가 끊겨서 따로 둔다.
 */
export type DemoMark = {
  "data-demo-id"?: string;
  "data-demo-key"?: string | number;
};

export type BtnProps = DemoMark & {
  children: React.ReactNode;
  type?: "primary" | "secondary";
  onClick?: () => void;
  disabled?: boolean;
  className?: string;
  buttonType?: "button" | "submit" | "reset";
};

export type InputProps = DemoMark & {
  label: string;
  placeholder?: string;
  value?: string;
  onChange?: (value: string) => void;
  name?: string;
  type?: string;
  disabled?: boolean;
  className?: string;
  /** 브라우저·비밀번호 관리자가 값을 채워 넣을 수 있도록 하는 힌트 (예: "username", "current-password"). */
  autoComplete?: string;
  required?: boolean;
  /** 서버의 @Size 상한과 맞춘다 — 넘겨 보내고 400을 받느니 입력 단계에서 막는 편이 낫다. */
  maxLength?: number;
};

export type CardProps = {
  title?: string;
  children: React.ReactNode;
  className?: string;
  contentClassName?: string;
};

export type TabsProps = {
  tabs: string[];
  active: string;
  setActive: (tab: string) => void;
};

export type TableProps = {
  headers: string[];
  data: React.ReactNode[][];
  getRowProps?: (row: React.ReactNode[], rowIdx: number) => React.HTMLAttributes<HTMLTableRowElement> & DemoMark;
};
