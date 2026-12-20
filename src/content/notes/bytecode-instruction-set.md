---
title: 字节码指令集：九类指令与它们真正在做的事
section: 类文件与字节码
order: 6
description: 按功能过一遍 JVM 指令，并用一段真实方法的反汇编逐条对照。
published: false
---

本文基于 **JDK 25 LTS** 的 HotSpot 指令集。示例反汇编取自本机 `javac 17.0.17`；JDK 25 编译同一段源码，指令基本一致。

## 指令的形状

Java 字节码对虚拟机，就像汇编语言对计算机，属于最基本的执行命令。

Java 虚拟机的指令由两部分构成：一个字节长度的、代表某种特定操作含义的数字（**操作码 Opcode**），以及跟随其后的零至多个代表操作所需参数（**操作数 Operands**）。由于虚拟机采用**面向操作数栈而非寄存器**的结构，大多数指令不包含操作数，只有一个操作码。

操作码长度被限制在一个字节（0–255），这意味着**指令集的操作码总数不可能超过 256 条**。

熟悉指令对动态字节码生成、反编译 Class 文件、Class 文件修补都很有价值，所以读字节码是了解虚拟机的基础技能。

### 执行模型

不考虑异常处理的话，解释器最基本的执行模型可以用这段伪代码理解：

```java
do {
    自动计算PC寄存器的值加1;
    根据PC寄存器的指示位置，从字节码流中取出操作码;
    if (字节码存在操作数) 从字节码流中取出操作数;
    执行操作码所定义的操作;
} while (字节码长度 > 0)
```

### 字节码与数据类型

大多数指令都包含其操作对应的数据类型信息。例如 `iload` 从局部变量表加载 int 到操作数栈，`fload` 加载的则是 float。

大部分与类型相关的指令，**助记符里都有特殊字符表明为哪种类型服务**：

- `i`：int
- `l`：long
- `s`：short
- `b`：byte
- `c`：char
- `f`：float
- `d`：double

也有指令**没有明确的类型字母**，比如 `arraylength`，操作数永远是一个数组对象；`goto` 则是与数据类型完全无关的。

**大部分指令都不支持 byte、char、short，甚至没有任何指令支持 boolean**。编译器会在编译期或运行期把 byte、short 带符号扩展为 int，把 boolean、char 零位扩展为 int。处理这几种类型的数组时，也会转换成对应的 int 类型指令。所以**对 boolean、byte、short、char 的运算，实际都是用 int 作为运算类型**。

### 指令分类

按用途大致分九类：

1. 加载与存储指令
2. 算术指令
3. 类型转换指令
4. 对象的创建与访问指令
5. 方法调用与返回指令
6. 操作数栈管理指令
7. 控制转移指令
8. 异常处理指令
9. 同步控制指令

在做值相关操作时：一条指令可以从局部变量表、常量池、堆中对象、方法调用、系统调用等取得数据，压入操作数栈；另一条指令可以从操作数栈取了多个值，完成赋值、加减乘除、方法传参、系统调用等操作。

## 用一段代码当样本

后面所有片段都来自这个类，它是刻意拼出来的：有循环、自动装箱、字符串拼接、lambda、异常、同步、switch。

```java
import java.util.List;
import java.util.function.Function;

public class BytecodeTour {
    private int counter;

    public int sum(List<Integer> xs) {
        int total = 0;
        for (int x : xs) {
            total += x;
        }
        return total;
    }

    public String greet(String name) {
        return "hello, " + name;
    }

    public Function<Integer, Integer> doubler() {
        return x -> x * 2;
    }

    public int safeDivide(int a, int b) {
        try {
            return a / b;
        } catch (ArithmeticException e) {
            return -1;
        }
    }

    public synchronized void inc() {
        counter++;
    }

    public int pick(int a) {
        switch (a) {
            case 1: return 10;
            case 2: return 20;
            default: return 0;
        }
    }
}
```

## 一、加载与存储

加载和存储指令用于把数据在栈帧的局部变量表和操作数栈之间来回传递。

先复习两个结构，因为所有加载存储指令都在它们之间搬东西。

**操作数栈**：解释执行时，为方法分配栈帧会开辟一块空间存放操作数和返回结果。执行每条指令前，操作数必须已被压入操作数栈；执行时弹出所需操作数，再把结果压回。

![操作数栈示意](/imgs/jvm/bytecode-examples/v2-f02f71031982c76c9e2f2a402d577332_720w.jpg)

以 `iadd` 为例，执行前栈顶两个元素是 int 1 和 2，`iadd` 弹出这两个 int，把和 3 压回栈中。

![iadd 的执行](/imgs/jvm/bytecode-examples/v2-6148d9f5afaba1c718dbd8ae64ee9a08_720w.jpg)

`iadd` 只消耗栈顶两个元素，对距离栈顶为 2 的元素（图中问号）既不关心也不会修改。

**局部变量表**：虚拟机把局部变量区当成一个数组，依次存放 `this` 指针（仅非静态方法）、传入的参数、字节码中的局部变量。和操作数栈一样，long 和 double 占两个单元，其余类型占一个单元。

![局部变量表布局](/imgs/jvm/bytecode-examples/1605618857994.png)

```java
public void foo(long l, float f) {
    {
        int i = 0;
    }
    {
        String s = "Hello, World";
    }
}
```

![foo 的槽位分配](/imgs/jvm/bytecode-examples/v2-42a0e973802ddaaea6401cf022e47da0_720w.png)

局部变量表是和性能调优关系最密切的部分。**局部变量表中的变量也是重要的 GC 根节点**，只要被它直接或间接引用的对象都不会被回收。

### 局部变量压栈指令

- `xload_<n>`（x 为 i、l、f、d、a，n 为 0 到 3）
- `xload`（x 为 i、l、f、d、a）

`xload_n` 表示把第 n 个局部变量压入操作数栈，比如 `iload_1`、`fload_0`、`aload_0`。`aload_n` 表示压入一个对象引用。`xload` 通过参数指定位置，用于局部变量超过 4 个的情况。

助记符里的 `_<n>` 代表一组指令（`iload_<n>` 就是 `iload_0` 到 `iload_3`）。这组指令**表面上没有操作数，操作数隐含在指令里**，语义与带操作数的通用指令完全一致。压缩指令体积的意图很明显：前几个槽位最常用，编进操作码能省一个字节。

```java
public void load(int num, Object obj, long count, boolean flag, short[] arr) {
    System.out.println(num);
    System.out.println(obj);
    System.out.println(count);
    System.out.println(flag);
    System.out.println(arr);
}
```

![局部变量压栈](/imgs/jvm/bytecode-examples/1605751245517.png)

`sum` 方法的开头就是这一组：

```text
0: iconst_0        // total = 0，压 0
1: istore_2        // 弹出存到槽位 2
```

为什么用槽位 2 而不是 0？因为 `sum` 是实例方法，槽位 0 存 `this`，槽位 1 存参数 `xs`。**局部变量表的槽位按"this、参数、局部变量"的顺序分配**，不是按声明位置。

循环体内出现 `istore 4` 和 `iload 4`：

```text
30: istore        4   // 索引 4，超过 3 只能用带操作数的形式
32: iload_2
33: iload         4
35: iadd
36: istore_2
```

同一个方法里两种写法并存，只因为索引是否落在 0–3。索引超过 255 时，编译器会插入 `wide` 前缀拓宽操作数。

### 常量入栈指令

常量入栈指令把常数压入操作数栈，分 const、push、ldc 三个系列。

**const 系列**：常量隐含在指令本身里。`iconst_<i>`（i 从 -1 到 5）、`lconst_<l>`（0 到 1）、`fconst_<f>`（0 到 2）、`dconst_<d>`（0 到 1）、`aconst_null`。

- `iconst_m1` 压 -1，`iconst_x` 压 x
- `lconst_0`、`lconst_1` 压长整数 0 和 1
- `fconst_0/1/2` 压浮点 0、1、2
- `dconst_0/1` 压 double 0 和 1
- `aconst_null` 压 null

规律是助记符第一个字符表示类型：i 整数、l 长整型、f 浮点、d 双精度、a 对象引用。

**push 系列**：`bipush` 接收 8 位整数作为参数，`sipush` 接收 16 位整数，都把参数压栈。

**ldc 系列**：以上都不满足时用 `ldc`，它接收一个 8 位参数，指向常量池中 int、float 或 String 的索引，把指定内容压栈。`ldc_w` 接收两个 8 位参数，索引范围更大。要压 long 或 double 则用 `ldc2_w`。

![常量入栈指令一览](/imgs/jvm/bytecode-examples/v2-d3fe56d5b8973692a5c09436a41bfd95_720w.jpg)

```java
public void pushConstLdc() {
    int a = 5;
    int b = 6;
    int c = 127;
    int d = 128;
    int e = 1234567;
}
```

![push 与 ldc 的边界](/imgs/jvm/bytecode-examples/image-20210102140300424.png)

`127` 走 `bipush`，`128` 也走 `bipush`（byte 是 -128~127，所以 128 会变成…——实际上 128 超出 byte 范围，编译器用 `sipush`），`1234567` 超出 short 范围，只能走 `ldc`。三个值的分界线就是指令的选择依据。

```java
public void constLdc() {
    long a1 = 1;
    long a2 = 2;
    float b1 = 2;
    float b2 = 3;
    double c1 = 1;
    double c2 = 2;
    Date d = null;
}
```

![long 与 double 用 ldc2_w](/imgs/jvm/bytecode-examples/image-20210102140500050.png)

### 出栈装入局部变量表指令

`xstore`（x 为 i、l、f、d、a）、`xstore_n`（n 为 0 到 3）、`xastore`（x 为 i、l、f、d、a、b、c、s）。

- `istore_n` 从操作数栈弹出一个整数，赋给局部变量 n。
- `xstore` 没有隐含参数，需要提供一个 byte 参数指定目标槽位。
- `xastore` 专门针对数组。以 `iastore` 为例，执行前栈顶需准备三个元素：值、索引、数组引用，它会弹出这三个值，把值赋给数组指定索引。

为了压缩指令大小，前几个槽位用专门指令表示。局部变量表很大、槽位大于 3 时，才用 `istore` 加参数。

![store 系列](/imgs/jvm/bytecode-examples/1605753280558.png)

## 二、算术指令

算术指令对操作数栈上的两个值做运算，并把结果重新压栈。大体分两类：对整型数据的和对浮点型数据的。

![算术指令分类](/imgs/jvm/bytecode-examples/v2-2194dedaee514f74674b28e6d4551239_720w.jpg)

所有算术指令：

- 加法：`iadd`、`ladd`、`fadd`、`dadd`
- 减法：`isub`、`lsub`、`fsub`、`dsub`
- 乘法：`imul`、`lmul`、`fmul`、`dmul`
- 除法：`idiv`、`ldiv`、`fdiv`、`ddiv`
- 求余：`irem`、`lrem`、`frem`、`drem`
- 取反：`ineg`、`lneg`、`fneg`、`dneg`
- 自增：`iinc`
- 位移：`ishl`、`ishr`、`iushr`、`lshl`、`lshr`、`lushr`
- 按位或：`ior`、`lor`
- 按位与：`iand`、`land`
- 按位异或：`ixor`、`lxor`
- 比较：`dcmpg`、`dcmpl`、`fcmpg`、`fcmpl`、`lcmp`

```java
public static int bar(int i) {
    return ((i + 1) - 2) * 3 / 4;
}
```

![表达式的栈变化](/imgs/jvm/bytecode-examples/v2-23f4c4b6d12d908f665c6ec98c6278f0_720w.jpg)

**byte、short、char、boolean 没有专用算术指令**，运算一律用 int 指令处理，数组也一样。

### 溢出、舍入与 NaN

数据运算可能溢出，两个很大的正整数相加，结果可能是个负数。虚拟机规范**没有明确规定整型溢出的结果**，只规定了整型运算中除法指令和求余指令遇到除数为 0 时，会抛 `ArithmeticException`。

浮点运算有两种舍入模式：

- **向最接近数舍入**：运算结果必须舍入到适当精度，非精确结果舍入为可表示的最接近精确值；若两种可表示形式一样接近，优先选最低有效位为零的。
- **向零舍入**：浮点转整数时使用，在目标类型中选一个最接近但不大于原值的数字。

溢出产生有符号无穷大；结果没有明确数学定义时用 NaN，而且**所有以 NaN 为操作数的算术操作，结果都返回 NaN**。

```java
public void method1() {
    int i = 10;
    double j = i / 0.0;          // Infinity
    System.out.println(j);

    double d1 = 0.0;
    double d2 = d1 / 0.0;        // NaN
    System.out.println(d2);
}
```

整数除零抛异常，浮点除零得到 Infinity，0.0/0.0 得到 NaN——同一个除号，两套语义。

### iinc 与自增

`iinc` 是唯一**直接操作局部变量表、不经过操作数栈**的算术指令。

关于 `i++` 和 `++i`，原稿的结论值得保留并说准确：**作为单独语句时，两者字节码完全相同**，都是 `iinc`：

```java
public void m1() { int i = 10; i++; }
public void m2() { int i = 10; ++i; }
```

```text
m1:                       m2:
0: bipush 10              0: bipush 10
2: istore_1               2: istore_1
3: iinc 1, 1              3: iinc 1, 1
6: return                 6: return
```

**参与表达式运算时**才有区别，区别在 `iload` 和 `iinc` 的先后顺序：

```java
public void m3() { int i = 10; int a = i++; }   // 先取值，再加
public void m4() { int j = 20; int b = ++j; }   // 先加，再取值
```

```text
m3:                           m4:
0: bipush 10                  0: bipush 20
2: istore_1                   2: istore_1
3: iload_1      ← 先读        3: iinc 1, 1   ← 先加
4: iinc 1, 1    ← 后加        6: iload_1     ← 后读
7: istore_2                   7: istore_2
```

`i = i++` 之所以“等于没加”，原因就在 m3 的顺序里：`iload_1` 先把旧值压栈，`iinc` 把变量加了 1，最后 `istore_2` 又把栈上的旧值写回去。

![自增的三种形态](/imgs/jvm/bytecode-examples/1605756569500.png)

![参与运算时的顺序](/imgs/jvm/bytecode-examples/1605756831808.png)

![i = i++ 的结果](/imgs/jvm/bytecode-examples/1605757017928.png)

### 比较指令

比较指令比较栈顶两个元素大小，把结果入栈：`dcmpg`、`dcmpl`、`fcmpg`、`fcmpl`、`lcmp`。首字符 d 表示 double，f 表示 float，l 表示 long。

float 和 double 有 NaN，所以各有两个版本。以 fcmp 为例，设栈顶为 v2、次顶为 v1：v1 = v2 压 0，v1 > v2 压 1，v1 < v2 压 -1。**遇到 NaN 时，fcmpg 压 1，fcmpl 压 -1**。

long 没有 NaN，所以 `lcmp` 只需一个。

> 只有数值类型才能谈大小，boolean 和引用类型不能比较大小。

## 三、类型转换

类型转换指令在两种数值类型之间转换，一般用于实现显式类型转换，或解决“指令无法与数据类型一一对应”的问题。

### 宽化类型转换

小范围向大范围的安全转换，虚拟机直接支持，都有对应指令：

- int → long、float、double：`i2l`、`i2f`、`i2d`
- long → float、double：`l2f`、`l2d`
- float → double：`f2d`

简化成链就是 `int → long → float → double`。

```java
public void upCast1() {
    int i = 10;
    long l = i;
    float f = i;
    double d = i;

    float f1 = l;
    double d1 = l;
    double d2 = f1;
}
```

精度损失方面：int → long、int → double 不会丢信息，前后精确相等；但 **int/long → float、long → double 可能丢几个最低有效位**，结果按 IEEE 754 最接近舍入模式得到。这种损失不会抛异常。

```java
int i = 123123123;
float f = i;
System.out.println(f);          // 123123120，末位丢了

long l = 123123123123123123L;
double d = l;
System.out.println(d);          // 1.2312312312312312E17
```

byte、char、short 到 int 的“转换”其实不存在：byte 转 int 虚拟机不做实质处理，只是操作数栈上换了个数据；byte 转 long 用的是 `i2l`，内部已经当成 int。原因有两条：一是**指令总数只有 256 个名额**，给 byte、short 各准备一套会让指令数量大增；二是局部变量槽位固定 32 位，byte、short 存进去也占 32 位，没必要区分。

### 窄化类型转换

- int → byte、short、char：`i2b`、`i2c`、`i2s`
- long → int：`l2i`
- float → int、long：`f2i`、`f2l`
- double → int、long、float：`d2i`、`d2l`、`d2f`

窄化可能改变正负号、数量级，导致精度丢失。但规范明确规定：**数值类型的窄化转换指令永远不可能抛运行时异常**。

```java
int i = 128;
byte b = (byte) i;
System.out.println(b);   // -128，溢出后静默回绕
```

浮点窄化为整数 T（int 或 long）的规则：

- 值是 NaN，结果为 0。
- 不是无穷大时，按向零舍入取整得到 v；v 在 T 的范围内则结果为 v，否则按 v 的符号取 T 的最大或最小值。

double 窄化为 float 时按最接近数舍入，并判断三条：绝对值太小无法表示返回正负 0；太大返回正负无穷；NaN 转为 float 的 NaN。

```java
double d1 = Double.NaN;
int i = (int) d1;                // 0

double d2 = Double.POSITIVE_INFINITY;
long l = (long) d2;              // Long.MAX_VALUE
int j = (int) d2;                // Integer.MAX_VALUE
float f = (float) d2;            // Infinity
```

## 四、对象的创建与访问

虚拟机在字节码层面对面向对象做了深入支持，细分为创建、字段访问、数组操作、类型检查四组。

### 创建指令

类实例和数组都是对象，但创建它们的指令不同。

**`new`**：接收一个指向常量池的索引，表示要创建的类型，执行完把对象引用压栈。注意它**只分配、不初始化**，后面必然跟一条 `invokespecial <init>`。

```java
public void newInstance() {
    Object obj = new Object();
    File file = new File("atguigu.avi");
}
```

![new 与 invokespecial](/imgs/jvm/bytecode-examples/image-20210102152738864.png)

**创建数组**：`newarray` 创建基本类型数组，`anewarray` 创建引用类型数组，`multianewarray` 创建多维数组。

```java
public void newArray() {
    int[] intArray = new int[10];
    Object[] objArray = new Object[10];
    int[][] mintArray = new int[10][10];
    String[][] strArray = new String[10][];
}
```

### 字段访问指令

- 类字段（static）：`getstatic`、`putstatic`
- 实例字段：`getfield`、`putfield`

`getstatic` 含一个指向常量池 `Fieldref` 的索引，作用是获取指定字段的值并压栈。

```java
public void sayHello() {
    System.out.println("Hello");
}
```

<div class="run-result">
<p>运行结果</p>
<pre><code>0 getstatic #8 &lt;java/lang/System.out&gt;
3 ldc #9 &lt;Hello&gt;
5 invokevirtual #10 &lt;java/io/PrintStream.println&gt;
8 return</code></pre>
</div>

![getstatic 的解析](/imgs/jvm/bytecode-examples/v2-fa012d77b689afaaa7a41848171d0bb9_720w.jpg)

![字段访问指令](/imgs/jvm/bytecode-examples/v2-77b90d38ac51ff0afebe3683d368c999_720w.jpg)

![字段访问的操作数](/imgs/jvm/bytecode-examples/v2-544e73b020dc40c69538eae4e553fd52_720w.jpg)

```java
class Order {
    int id;
    static String name;
}

public void setOrderId() {
    Order order = new Order();
    order.id = 1001;             // putfield
    System.out.println(order.id); // getfield

    Order.name = "ORDER";        // putstatic
    System.out.println(Order.name); // getstatic
}
```

![实例字段与静态字段](/imgs/jvm/bytecode-examples/image-20210102170221225.png)

### 数组操作指令

- 加载数组元素到栈：`baload`、`caload`、`saload`、`iaload`、`laload`、`faload`、`daload`、`aaload`
- 把栈顶值存入数组：`bastore`、`castore`、`sastore`、`iastore`、`lastore`、`fastore`、`dastore`、`aastore`
- 取数组长度：`arraylength`，弹出栈顶数组，把长度压栈

![数组指令](/imgs/jvm/bytecode-examples/v2-6114c2e6274a7036421ca4c33ac0100b_720w.jpg)

`xaload` 执行时要求栈顶元素是索引 i、次顶是数组引用 a，弹出这两个元素后把 `a[i]` 压栈。`xastore` 则需要三个元素：值、索引、数组引用。

```java
public void setArray() {
    int[] intArray = new int[10];
    intArray[3] = 20;
    System.out.println(intArray[1]);
}
```

![数组存取](/imgs/jvm/bytecode-examples/image-20210102170844977.png)

```java
public void arrLength() {
    double[] arr = new double[10];
    System.out.println(arr.length);
}
```

![arraylength](/imgs/jvm/bytecode-examples/image-20210102170959810.png)

### 类型检查指令

- `checkcast`：检查强制类型转换是否可行，可行则不改栈，否则抛 `ClassCastException`
- `instanceof`：判断对象是否是某个类的实例，结果压栈

```java
public String checkCast(Object obj) {
    if (obj instanceof String) {
        return (String) obj;
    } else {
        return null;
    }
}
```

![instanceof 与 checkcast](/imgs/jvm/bytecode-examples/image-20210102171215650.png)

`sum` 里的 for-each 把这两条指令的成本摊开了：

```text
 2: aload_1
 3: invokeinterface #7,  1    // List.iterator()
 8: astore_3
 9: aload_3
10: invokeinterface #13, 1    // Iterator.hasNext()
15: ifeq          40
18: aload_3
19: invokeinterface #19, 1    // Iterator.next()，返回 Object
24: checkcast     #23        // 强转成 Integer
27: invokevirtual #25        // Integer.intValue()，拆箱
30: istore        4
```

`for (int x : xs)` 表面上没有任何转换，字节码里却有一次 `checkcast` 和一次 `intValue()`。循环一百万次就是两百万次额外调用——这就是"能用 `int[]` 就别用 `List<Integer>`"在指令层面的依据。

## 五、方法调用与返回

### 五条调用指令

- **`invokevirtual`**：调用对象的实例方法，按实际类型分派，支持多态。这是 Java 里最常见的方法分派方式。
- **`invokeinterface`**：调用接口方法，运行时搜索由特定对象实现的接口方法。
- **`invokespecial`**：调用需要特殊处理的实例方法，包括构造器 `<init>`、私有方法、父类方法。这些都是**静态类型绑定**，不做动态派发。
- **`invokestatic`**：调用类方法（static），**静态绑定**。
- **`invokedynamic`**：调用动态绑定方法，JDK 7 加入。前四条的分派逻辑固化在虚拟机内部，而它的分派逻辑**由用户设定的引导方法决定**。

```java
public void invoke1() {
    Date date = new Date();      // invokespecial：构造器
    Thread t1 = new Thread();    // invokespecial：构造器
    super.toString();            // invokespecial：父类方法
    methodPrivate();             // invokespecial：私有方法
}

public void invoke2() {
    methodStatic();              // invokestatic
}

public void invoke3() {
    Thread t1 = new Thread();
    ((Runnable) t1).run();       // invokeinterface
    Comparable<Integer> com = null;
    com.compareTo(123);          // invokeinterface
}

public void invoke4() {
    System.out.println("hello"); // invokevirtual
    Thread t1 = null;
    t1.run();                    // invokevirtual
}
```

再看接口方法的补充例子：

```java
public class InterfaceMethodTest {
    public static void main(String[] args) {
        AA aa = new BB();
        aa.method2();       // invokeinterface
        AA.method1();       // invokestatic
    }
}

interface AA {
    static void method1() {}
    default void method2() {}
}

class BB implements AA {}
```

`greet` 里能看到 `invokedynamic`：

<div class="run-result">
<p>运行结果</p>
<pre><code>0: aload_1
1: invokedynamic #29,  0   // InvokeDynamic #0:makeConcatWithConstants:(Ljava/lang/String;)Ljava/lang/String;
6: areturn</code></pre>
</div>

`"hello, " + name` 在 JDK 9 之后是 `invokedynamic`，引导方法是 `StringConcatFactory.makeConcatWithConstants`，配方存在 `BootstrapMethods` 里。JDK 8 下这里是 `new StringBuilder` + `append` + `toString`，两者读法完全不同。

`doubler()` 更彻底，整个 lambda 只编译成一条 `invokedynamic`，加上一个编译器生成的私有静态方法：

<div class="run-result">
<p>运行结果</p>
<pre><code>public java.util.function.Function&lt;Integer, Integer&gt; doubler();
   0: invokedynamic #33,  0   // InvokeDynamic #1:apply:()Ljava/util/function/Function;
   5: areturn

private static java.lang.Integer lambda$doubler$0(java.lang.Integer);
   0: aload_0
   1: invokevirtual #25       // Integer.intValue()
   4: iconst_2
   5: imul
   6: invokestatic  #45       // Integer.valueOf(int)
   9: areturn</code></pre>
</div>

lambda 不是语法糖变成匿名内部类（那是 JDK 8 之前的方案），而是一个方法引用被包装成 `Function` 实例。装箱拆箱在方法体里照旧发生，所以 `x -> x * 2` 作用在 `Integer` 上并不比手写循环便宜。

### 返回指令

返回指令按返回值类型区分：`ireturn`（boolean、byte、char、short、int）、`lreturn`、`freturn`、`dreturn`、`areturn`，以及供 void 方法、实例初始化方法、类初始化方法使用的 `return`。

![返回指令](/imgs/jvm/bytecode-examples/v2-afca3d055c5220e038215f4133c7f27d_720w.jpg)

`ireturn` 弹出当前栈帧操作数栈的顶层元素，压入调用者栈帧的操作数栈，当前栈帧里其他元素全部丢弃。如果当前是 synchronized 方法，还会隐含执行一次 `monitorexit` 退出临界区。最后丢弃当前帧，恢复调用者的帧，控制权交回调用者。

```java
public int returnInt() { int i = 500; return i; }
public double returnDouble() { return 0.0; }
public String returnString() { return "hello,world"; }
public int[] returnArr() { return null; }
public float returnFloat() { int i = 10; return i; }
public byte returnByte() { return 0; }
public void methodReturn() { int i = returnByte(); }
```

`returnByte()` 返回 byte，实际用的仍是 `ireturn`——JVM 里 byte 的返回值按 int 处理。

## 六、操作数栈管理指令

这类指令直接操作操作数栈：

- 弹出并废弃栈顶一或两个元素：`pop`、`pop2`
- 复制栈顶一个或两个值并重新压栈：`dup`、`dup2`、`dup_x1`、`dup2_x1`、`dup_x2`、`dup2_x2`
- 交换栈顶两个 Slot：`swap`（虚拟机没有交换两个 64 位数值的指令）
- `nop`：字节码 0x00，什么都不做，可用于调试、占位

这些指令是通用型，压入弹出不关心具体数据类型。

- 不带 `_x` 的复制栈顶数据：`dup` 复制 1 个 Slot（1 个 int 或 1 个引用），`dup2` 复制 2 个 Slot（1 个 long，或 2 个 int，或 1 个 int 加 1 个 float）。
- 带 `_x` 的复制栈顶数据并插入栈顶以下某位置。插入位置 = `dup` 的系数 + `x` 的系数：
  - `dup_x1`：1+1=2，插到栈顶 2 个 Slot 下面
  - `dup_x2`：1+2=3
  - `dup2_x1`：2+1=3
  - `dup2_x2`：2+2=4

`inc()` 里能看到 `dup` 的必要性：

```text
0: aload_0
1: dup                // 复制 this：一份给 getfield，一份留给 putfield
2: getfield     #39   // Field counter:I
5: iconst_1
6: iadd
7: putfield     #39   // Field counter:I
10: return
```

`getfield` 和 `putfield` 都需要"对象引用 + 值"，而值要算出来才存在。所以先把 `this` 复制一份：一份被 `getfield` 消耗，另一份留到 `putfield`。没有 `dup`，这个自增就得写两遍 `aload_0`。

```java
public long nextIndex() {
    return index++;
}
private long index = 0;
```

![nextIndex 的栈操作](/imgs/jvm/bytecode-examples/image-20210102204714038.png)

返回 long 又自增，栈上要同时出现 long（占两 Slot）和自增后的值，`dup2` 就派上用场了。

## 七、控制转移

### 条件跳转指令

`ifeq`、`iflt`、`ifle`、`ifne`、`ifgt`、`ifge`、`ifnull`、`ifnonnull`。都接收两个字节的操作数，用于计算跳转位置（16 位有符号整数作为当前 offset）。

统一含义：**弹出栈顶元素，测试是否满足条件，满足则跳转到给定位置**。

![条件跳转](/imgs/jvm/bytecode-examples/v2-f7d20caafd534460e2d82f6bc92c8da1_720w.jpg)

几条规则：

1. 与前面运算规则一致。
2. boolean、byte、char、short 的条件分支比较，都用 int 比较指令完成。
3. long、float、double 的比较，先执行相应类型的比较指令，返回一个整型值到栈中，再执行 int 的分支比较完成跳转。
4. 因此 **int 类型的条件分支指令最丰富也最强大**。

```java
public void compare1() {
    int a = 0;
    if (a != 0) {
        a = 10;
    } else {
        a = 20;
    }
}

public boolean compareNull(String str) {
    if (str == null) {
        return true;
    } else {
        return false;
    }
}
```

```java
public void compare2() {
    float f1 = 9;
    float f2 = 10;
    System.out.println(f1 < f2);   // 先 fcmpg，再 ifge/iflt
}
```

![比较指令加条件跳转](/imgs/jvm/bytecode-examples/image-20210102210615477.png)

### 比较条件跳转指令

把比较和跳转合二为一：`if_icmpeq`、`if_icmpne`、`if_icmplt`、`if_icmpgt`、`if_icmple`、`if_icmpge`、`if_acmpeq`、`if_acmpne`。

以 `i` 开头针对 int（也包括 short、byte），以 `a` 开头表示对象引用比较。

![比较条件跳转](/imgs/jvm/bytecode-examples/v2-8312227ffb426bbd942f8a297aed28fa_720w.jpg)

执行时栈顶需准备两个元素，指令执行完后这两个元素被清空，**没有任何数据入栈**。条件成立就跳转，否则执行下一条。

```java
public void ifCompare1() {
    int i = 10;
    int j = 20;
    System.out.println(i > j);
}

public void ifCompare3() {
    Object obj1 = new Object();
    Object obj2 = new Object();
    System.out.println(obj1 == obj2);   // if_acmpne
    System.out.println(obj1 != obj2);   // if_acmpeq
}
```

### 多条件分支跳转

专为 switch-case 设计：`tableswitch` 和 `lookupswitch`。

![tableswitch 与 lookupswitch](/imgs/jvm/bytecode-examples/v2-56c52b724c6582d4e7e280799454465f_720w.jpg)

区别在 case 值的分布：

- **`tableswitch` 要求分支值连续**，内部只存起始值、终止值和若干跳转偏移量，给定 index 立即定位，**效率高**，但空洞也要占位。
- **`lookupswitch` 存离散的 case-offset 对**，每次执行要搜索全部对，找到匹配的 case，**效率较低**；出于效率考虑，case-offset 对按 case 值排序，找不到就跳 default。

![tableswitch 结构](/imgs/jvm/bytecode-examples/v2-aa17ade38e629053dd493fb70711b539_720w.jpg)

![lookupswitch 结构](/imgs/jvm/bytecode-examples/v2-b7978df81b06a79570660ecc4954156f_720w.jpg)

```java
public void swtich1(int select) {   // case 1,2,3 连续 → tableswitch
    int num;
    switch (select) {
        case 1: num = 10; break;
        case 2: num = 20;  // 故意不 break，看 fall-through
        case 3: num = 30; break;
        default: num = 40;
    }
}

public void swtich2(int select) {   // case 100,500,200 离散 → lookupswitch
    int num;
    switch (select) {
        case 100: num = 10; break;
        case 500: num = 20; break;
        case 200: num = 30; break;
        default: num = 40;
    }
}
```

`pick` 只有 1、2 两个 case，编译器给的仍是 `lookupswitch`：

<div class="run-result">
<p>运行结果</p>
<pre><code>0: iload_1
1: lookupswitch  { // 2
             1: 28
             2: 31
       default: 34
   }</code></pre>
</div>

所以"case 少就一定 tableswitch"是错的。选哪个看分布，不看个数。

### 无条件跳转

`goto` 接收两个字节的操作数，组成带符号整数，指定指令偏移量，执行即跳转到该位置。偏移量超出双字节范围时用 `goto_w`，接收 4 个字节操作数。

`jsr`、`jsr_w`、`ret` 也是无条件跳转，但主要用于早期的 try-finally，已被虚拟机逐渐废弃。

![goto](/imgs/jvm/bytecode-examples/v2-c4d88c0f5e59dab8d1b7ef1eb7fec143_720w.jpg)

`sum` 的循环骨架就是这两种跳转：

```text
15: ifeq          40   // hasNext 返回 0 就跳到 40
...
37: goto          9    // 回到 hasNext
40: iload_2
41: ireturn
```

```java
public void whileInt() {
    int i = 0;
    while (i < 100) {
        String s = "atguigu.com";
        i++;
    }
}

public void whileDouble() {
    double d = 0.0;
    while (d < 100.1) {
        String s = "atguigu.com";
        d++;
    }
}
```

`while` 和 `for` 在字节码上相同，只有变量作用域不同：`for` 的循环变量出循环就失效，所以槽位可以复用。`do-while` 的区别是条件判断在循环体之后，跳转方向相反。

## 八、异常处理

### 抛出异常指令

`athrow`：Java 中显式抛出异常（`throw` 语句）都由它实现。

除了 `throw`，**规范还规定了许多运行时异常会在其他指令检测到异常状况时自动抛出**。比如整数运算除数为零时，`idiv` 或 `ldiv` 会抛 `ArithmeticException`。

注意：正常情况下操作数栈的压入弹出都是一条条指令完成的，**唯一例外是抛异常时，虚拟机会清除操作数栈上的所有内容，然后把异常实例压入调用者的操作数栈**。

异常处理分两个过程：

1. 异常对象的生成：`throw`（手动或自动）→ 指令 `athrow`
2. 异常的处理：try-catch-finally → 使用**异常表**

```java
public void throwZero(int i) {
    if (i == 0) {
        throw new RuntimeException("参数值为0");
    }
}

public void throwArithmetic() {
    int i = 10;
    int j = i / 0;      // idiv 自动抛 ArithmeticException
    System.out.println(j);
}
```

### 异常表

**catch 不是由字节码指令实现的**（早期用 jsr、ret），而是靠异常表。

如果一个方法定义了 try-catch 或 try-finally，就会创建一个异常表，保存每个异常处理块的信息：起始位置、结束位置、处理代码的偏移地址、被捕获异常类在常量池中的索引。

异常抛出时，虚拟机会在当前方法里寻找匹配的处理；找不到就强制结束当前方法、弹出栈帧，把异常抛给上层调用者。如果所有栈帧都弹出仍没找到，线程终止；如果异常在最后一个非守护线程里抛出，虚拟机会终止。

不管什么时候抛出异常，只要最终匹配到处理代码，就会继续执行。如果方法结束后没有抛异常，仍会执行 finally 块。

```java
public void tryCatch() {
    try {
        File file = new File("d:/hello.txt");
        FileInputStream fis = new FileInputStream(file);
        String info = "hello!";
    } catch (FileNotFoundException e) {
        e.printStackTrace();
    } catch (RuntimeException e) {
        e.printStackTrace();
    }
}
```

![异常表](/imgs/jvm/bytecode-examples/image-20210102215749014.png)

`safeDivide` 编译后的代码短得出人意料：

<div class="run-result">
<p>运行结果</p>
<pre><code>0: iload_1
1: iload_2
2: idiv
3: ireturn
4: astore_3
5: iconst_m1
6: ireturn

Exception table:
   from    to  target type
       0     3     4   Class java/lang/ArithmeticException</code></pre>
</div>

try 的范围写在异常表里：偏移 0 到 3 之间抛出 `ArithmeticException` 就跳到 4，同时异常对象被压栈——所以 4 处第一条是 `astore_3`，存进槽位 3 就是那个 `e`。

**异常表按顺序匹配**，多个 catch 从上到下，第一个匹配的生效。这就是"子类异常必须写在父类前面"的底层原因：写反了，父类条目先命中，子类分支永远不执行，javac 会直接报错。

一个经典问题：

```java
public static String func() {
    String str = "hello";
    try {
        return str;
    } finally {
        str = "atguigu";
    }
}
```

返回值是 `hello`。`return str` 先把引用压栈，finally 里改的是局部变量 `str` 指向，栈上那个引用不变。要改返回值，得在 finally 里 `return`——但那样会吞掉异常，别这么写。

![finally 不改变返回值](/imgs/jvm/bytecode-examples/image-20210102221046918.png)

## 九、同步控制

虚拟机支持两种同步结构：**方法级同步**和**方法内部一段指令序列的同步**，都由 monitor 支持。

### 方法级的同步

方法级同步是**隐式**的，不需要字节码指令控制，实现在方法调用和返回操作之中。虚拟机从方法表结构中的 `ACC_SYNCHRONIZED` 访问标志得知一个方法是否声明为同步方法。

调用方法时，指令会检查这个标志：

- 设置了，执行线程先持有同步锁，再执行方法，方法完成时（正常或非正常）释放。
- 执行期间线程持有锁，其他线程无法获得同一个锁。
- 如果同步方法执行期间抛异常且方法内部无法处理，锁会在异常抛到方法之外时自动释放。

```java
private int i = 0;
public synchronized void add() {
    i++;
}
```

对应字节码：

<div class="run-result">
<p>运行结果</p>
<pre><code>0 aload_0
1 dup
2 getfield #2 &lt;com/atguigu/java1/SynchronizedTest.i&gt;
5 iconst_1
6 iadd
7 putfield #2 &lt;com/atguigu/java1/SynchronizedTest.i&gt;
10 return</code></pre>
</div>

这段代码和普通无同步的代码没有区别，**没有 monitorenter 和 monitorexit**。因为对同步方法而言，虚拟机通过访问标志判断后会自动在调用前后加锁释放。`monitorenter`/`monitorexit` 是隐式存在的，不直接出现在字节码里。

![同步方法](/imgs/jvm/bytecode-examples/image-20210102221930992.png)

### 方法内指定指令序列的同步

同步一段指令序列，通常由 `synchronized` 语句块表示，虚拟机用 `monitorenter` 和 `monitorexit` 支持。

线程进入同步块时用 `monitorenter` 请求进入：若监视器计数器为 0 则准许进入；若为 1 且持有者是当前线程则重入；否则等待，直到计数器为 0。

退出时用 `monitorexit` 声明退出。任何对象都有一个监视器与之关联，用于判断是否被锁定。

两条指令都需要在栈顶压入对象，锁定和释放都针对这个对象的监视器。

**编译器必须确保无论方法以何种方式完成，每条 `monitorenter` 都执行对应的 `monitorexit`**。为此编译器会自动生成一个异常处理器，声明可处理所有异常，目的就是执行 `monitorexit`——这就是为什么字节码里 `monitorexit` 会出现两次，一次正常路径，一次异常路径。

值得注意的是虚拟线程：**JDK 24 起（JEP 491）虚拟线程阻塞在 `synchronized` 上不再固定载体线程**，早期"虚拟线程遇到 synchronized 就退化"的结论需要加版本限定。指令没变，运行时语义变了。

## 这一篇的结论

- 指令是一字节操作码加变长操作数，总数不超过 256 个，绝大多数零地址，靠操作数栈传递数据。
- boolean、byte、char、short 没有专用指令，一律按 int 处理。
- 局部变量表按"this、参数、局部变量"分配槽位，索引 0–3 有缩写形式，超过 255 用 `wide`。
- `i++` 和 `++i` 单独成句时字节码相同，参与表达式才因 `iload`/`iinc` 顺序不同。
- 五条 `invoke` 的区别在分派时机，`invokedynamic` 是唯一由引导方法决定目标的。
- 字符串拼接和 lambda 在 JDK 9+ 都落到 `invokedynamic`，JDK 8 的读法不再适用。
- 异常不是指令块，是异常表加 `athrow`；`synchronized` 修饰方法时连指令都不生成。
- `tableswitch` 与 `lookupswitch` 按 case 是否密集选择，不看 case 个数。
