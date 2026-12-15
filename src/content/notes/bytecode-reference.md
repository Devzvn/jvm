---
title: 字节码指令速查表
section: 类文件与字节码
order: 8
description: 按功能分组的 JVM 指令清单，读反汇编时用来回查。
published: false
---

## 怎么用这一页

指令不需要背。实际工作里只有两个时刻会用到它：读 `javap` 输出时对不上某条指令，或者写 ASM/字节码插桩时要选一条指令。这一页按功能分组，方便按“我要做什么”来找，而不是按字母序。

约定几条：

- 栈变化用 `→` 表示，左边是弹出，右边是压入，顺序按从栈顶往下写。
- `i`/`l`/`f`/`d`/`a` 是类型前缀：int、long、float、double、引用。
- 索引 0–3 都有缩写形式，例如 `iload_0` 等价于 `iload 0`，省一个字节。
- 十六进制操作码这里不列。需要精确编码时查 JVMS 第 6 章，或直接用 `javap -v` 看偏移。

基于 **JDK 25 LTS** 的指令集。指令集本身在 8 到 27 之间没有增删（`invokedynamic` 早在 JDK 7 就有了），新增能力都走属性表和常量池。

## 常量压栈

| 指令 | 说明 |
| --- | --- |
| `aconst_null` | 压入 `null` |
| `iconst_m1` … `iconst_5` | 压入 −1 到 5 的 int |
| `lconst_0` / `lconst_1` | 压入 long 0 / 1 |
| `fconst_0` / `fconst_1` / `fconst_2` | 压入 float 0 / 1 / 2 |
| `dconst_0` / `dconst_1` | 压入 double 0 / 1 |
| `bipush n` | 压入 byte 范围立即数 |
| `sipush n` | 压入 short 范围立即数 |
| `ldc idx` | 从常量池取 int/float/String/Class/MethodType/MethodHandle |
| `ldc_w idx` | 同上，宽索引（常量池超过 255 项时） |
| `ldc2_w idx` | 从常量池取 long/double（占两个槽位的常量） |

`ldc` 能取的常量类型随版本扩过：JDK 7 加了 `MethodType`/`MethodHandle`，JDK 11 加了 `Dynamic` 计算出的常量。`ldc2_w` 的 `2` 指的是“占两个常量池槽位”，不是“取两个值”。

## 加载与存储

局部变量表和操作数栈之间搬运：

| 指令 | 说明 |
| --- | --- |
| `iload n` / `lload n` / `fload n` / `dload n` / `aload n` | 局部变量 → 栈顶 |
| `iload_0` … `aload_3` | 索引 0–3 的缩写 |
| `istore n` / `lstore n` / `fstore n` / `dstore n` / `astore n` | 栈顶 → 局部变量 |
| `istore_0` … `astore_3` | 同上，缩写 |

数组元素读写单独一组：

| 指令 | 说明 |
| --- | --- |
| `iaload` / `laload` / `faload` / `daload` / `aaload` | 读数组元素：`arrayref, index → value` |
| `baload` / `caload` / `saload` | byte/boolean、char、short 数组读取 |
| `iastore` / `lastore` / `fastore` / `dastore` / `aastore` | 写数组元素：`arrayref, index, value →` |
| `bastore` / `castore` / `sastore` | byte/boolean、char、short 数组写入 |

`baload`/`bastore` 同时服务 `byte[]` 和 `boolean[]`，因为两者在栈上都按 int 处理。

## 操作数栈管理

不计算，只重排。写字节码或读编译器生成的代码时最常撞见的一组。

| 指令 | 说明 |
| --- | --- |
| `pop` | 弹出栈顶一个 slot |
| `pop2` | 弹出两个 slot（long/double 或两个 int） |
| `dup` | 复制栈顶 |
| `dup_x1` | 复制栈顶并插入到第二个 slot 之下 |
| `dup_x2` | 复制栈顶并插入到第三层之下 |
| `dup2` | 复制栈顶两个 slot |
| `dup2_x1` / `dup2_x2` | 两 slot 版本的插入复制 |
| `swap` | 交换栈顶两个 slot |

`dup` 的典型场景是字段自增：`getfield` 和 `putfield` 都需要对象引用，先复制一份省一次 `aload`。

## 算术与位运算

每种类型一套，`i`、`l`、`f`、`d` 前缀。

| 指令 | 说明 |
| --- | --- |
| `iadd` / `isub` / `imul` / `idiv` / `irem` | int 加减乘除取余（long/float/double 同理换前缀） |
| `ineg` | 取负 |
| `ishl` / `ishr` / `iushr` | 左移、算术右移、逻辑右移 |
| `iand` / `ior` / `ixor` | 按位与、或、异或 |
| `iinc n, delta` | 局部变量直接加常量，**不经过栈** |
| `lcmp` / `fcmpl` / `fcmpg` / `dcmpl` / `dcmpg` | 比较两个值，压入 −1、0、1 |

比较指令是为跳转服务的：JVM 没有直接比较两个 long 的条件跳转，得先用 `lcmp` 得到一个 int，再用 `iflt` 之类判断。

`fcmpl` 和 `fcmpg` 的区别只在遇到 `NaN` 时：`l` 版本压 −1，`g` 版本压 1。编译器按源码里的比较方向选，保证 `NaN` 参与比较时结果与 Java 语义一致（所有比较都为假）。

整数除法除零抛 `ArithmeticException`，浮点除零得到 `Infinity`，不抛异常——这是 `idiv` 和 `fdiv` 行为不同的地方。

## 类型转换

| 指令 | 说明 |
| --- | --- |
| `i2l` / `i2f` / `i2d` | int 拓宽 |
| `l2i` / `l2f` / `l2d` | long 转换（`l2i` 丢高位） |
| `f2i` / `f2l` / `f2d` | float 转换（`f2i` 向零取整） |
| `d2i` / `d2l` / `d2f` | double 转换 |
| `i2b` / `i2c` / `i2s` | 窄化到 byte / char / short，截断低位 |

窄化全部是静默截断，不抛异常、不报警告。`int` 转 `byte` 时只留低 8 位，`300` 会变成 `44`。

## 对象与数组

| 指令 | 说明 |
| --- | --- |
| `new Class` | 分配对象，**不调用构造器**，之后必须 `invokespecial <init>` |
| `newarray atype` | 基本类型数组 |
| `anewarray Class` | 引用类型数组 |
| `multianewarray Class, dims` | 多维数组 |
| `arraylength` | 取长度：`arrayref → length` |
| `getfield` / `putfield` | 实例字段读写 |
| `getstatic` / `putstatic` | 静态字段读写 |
| `checkcast Class` | 强转检查，失败抛 `ClassCastException` |
| `instanceof Class` | 类型判断，压 int 0/1 |
| `athrow` | 抛出栈顶异常对象 |
| `monitorenter` / `monitorexit` | 进入/退出监视器 |

`newarray` 的 `atype` 是数字编码：4 boolean、5 char、6 float、7 double、8 byte、9 short、10 int、11 long。这个编码表在 class 文件里是固定常量，手写字节码时容易记错。

`multianewarray` 的 `dims` 可以小于数组维度，此时只分配外层，内层留空——`new int[3][]` 就是这种形态。

## 控制转移

条件跳转的操作数是**相对当前指令的偏移**，`javap` 已经帮你算成了绝对偏移，直接看目标位置即可。

| 指令 | 说明 |
| --- | --- |
| `ifeq` / `ifne` / `iflt` / `ifge` / `ifgt` / `ifle` | 栈顶 int 与 0 比较，成立则跳转 |
| `if_icmpeq` / `if_icmpne` / `if_icmplt` / `if_icmpge` / `if_icmpgt` / `if_icmple` | 两个 int 比较 |
| `if_acmpeq` / `if_acmpne` | 两个引用比较 |
| `ifnull` / `ifnonnull` | 引用是否为 null |
| `goto` | 无条件跳转 |
| `goto_w` | 无条件跳转，4 字节偏移，方法超过 32KB 时用 |
| `tableswitch` | 密集整数分支，跳转表 |
| `lookupswitch` | 稀疏整数分支，有序查找 |

`jsr`/`ret` 是 JDK 6 之前 `finally` 的实现方式，早已被异常表取代。现代编译器不再生成，遇到只说明是极老的 class 文件。

## 方法调用与返回

| 指令 | 调用目标 | 分派 |
| --- | --- | --- |
| `invokestatic` | 静态方法 | 编译期确定 |
| `invokespecial` | 构造器、私有方法、`super.m()` | 编译期确定 |
| `invokevirtual` | 普通实例方法 | 运行期按实际类型 |
| `invokeinterface` | 接口方法 | 运行期，查接口方法表 |
| `invokedynamic` | 由引导方法决定 | 首次绑定后缓存 |

返回按类型分：`ireturn`、`lreturn`、`freturn`、`dreturn`、`areturn`、`return`。`return` 只用于 void 方法。

`invokedynamic` 是唯一会“首次执行时才知道要调什么”的指令，lambda、字符串拼接、动态语言调用都走它。读它必须配合常量池里的 `InvokeDynamic` 项和 `BootstrapMethods` 属性。

## 其他

| 指令 | 说明 |
| --- | --- |
| `nop` | 空操作 |
| `wide` | 前缀，把后续指令的索引操作数拓宽到 16 位 |
| `breakpoint` | 调试器保留，正常文件不会出现 |
| `impdep1` / `impdep2` | 实现保留指令 |

看到 `breakpoint` 或 `impdep*` 出现在正式 class 文件里，基本可以判断文件被改过（除非是调试态导出的）。

## 按现象查指令

实际排查时，更常见的路径是“这段源码编译成了什么”：

| 源码现象 | 对应的指令 |
| --- | --- |
| 字符串拼接 `a + b` | `invokedynamic`（JDK 9+），旧版本是 `StringBuilder` |
| 自动装箱 `Integer.valueOf(x)` | `invokestatic Integer.valueOf` |
| 拆箱 `x.intValue()` | `invokevirtual intValue` |
| `(String) obj` 强转 | `checkcast` |
| `obj instanceof Foo` | `instanceof` |
| 数组下标越界 | `iaload`/`aaload` 等抛 `ArrayIndexOutOfBoundsException` |
| 空指针 | `getfield`/`invokevirtual` 在 null 引用上触发 |
| `try` 块 | 异常表条目，不是指令 |
| `synchronized` 方法 | 只有 `ACC_SYNCHRONIZED` 标志，无指令 |
| `synchronized` 代码块 | `monitorenter` / `monitorexit`（exit 出现两次） |
| `assert` | `getstatic $assertionsDisabled` + `new AssertionError` |
| lambda | `invokedynamic` + 编译器生成的私有静态方法 |

这张表比指令表更常用。它的用法是反向的：先看到现象，再回查指令，确认自己理解了编译器做了什么。

## 结论

- 指令集从 JDK 8 到 27 没有再增删，变化都在常量池与属性表。
- 一族指令按类型加前缀，`i`/`l`/`f`/`d` 覆盖全部数值操作。
- 比较指令单独存在，因为跳转只认 int 和引用。
- 五条 `invoke` 的差别在分派时机，`invokedynamic` 要配合 `BootstrapMethods` 读。
- 真正常用的不是指令表，而是“源码现象 → 指令”的反查关系。
