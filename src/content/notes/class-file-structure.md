---
title: Class 文件结构总览
section: 类文件与字节码
order: 4
description: 从魔数到属性表，一份 class 文件由哪些部分拼成，每部分管什么。
published: false
---

本文基于 **JDK 25 LTS** 的 HotSpot 与 JVMS（Java SE 25 版）第 4 章。示例输出取自本机 `javac 17.0.17` 编译的产物，major version 是 61；用 JDK 25 编译同样的源码得到 69，结构完全一样，只有常量池条目的排列顺序可能不同。

## 概述

JVM 的基本组成以 HotSpot 为准：

![JVM 基本组成](/imgs/jvm/class-file/1605523188208.png)

### 字节码文件的跨平台性

1. Java 语言跨平台：write once, run anywhere。
2. 源码成功编译成字节码后，换平台运行不需要再次编译。
3. 这个优势今天不再那么稀缺。Python、PHP、Perl、Ruby、Lisp 都有强大的解释器，跨平台几乎成了语言的必备特性。
4. 真正稀缺的是：**Java 虚拟机是跨语言的平台**。

**Java 虚拟机不和包括 Java 在内的任何语言绑定，它只与"Class 文件"这种特定的二进制文件格式关联**。无论用什么语言开发，只要能把源文件编译成正确的 Class 文件，这种语言就能在虚拟机上执行。统一而强大的 Class 文件结构，就是 Java 虚拟机的基石和桥梁。

![JVM 的平台无关性](/imgs/jvm/class-file/chapter01-jvm-platform-independence.jpg)

所有 JVM 都遵守 Java 虚拟机规范，所以同一份字节码文件可以在各种 JVM 上运行。

要让 Java 程序正确运行在 JVM 中，源码必须被编译为符合 JVM 规范的字节码。**前端编译器**的任务，就是把符合 Java 语法规范的代码转换成符合 JVM 规范的字节码文件。

`javac` 就是这样一个前端编译器。它把 `.java` 编译为有效字节码的过程中经历四个步骤：**词法分析、语法分析、语义分析、生成字节码**。

![前端编译的四个阶段](/imgs/jvm/class-file/v2-d6592f081b7acdd1fb1404fcfd93089f_720w.jpg)

Oracle 的 JDK 软件包括两部分：把源码编译成虚拟机指令集的编译器，以及实现虚拟机的运行时环境。

### Java 的前端编译器

![前端编译器与后端编译器](/imgs/jvm/class-file/v2-5a817828182e3ba70446c512f69f6f57_720w.jpg)

源码的编译结果是字节码，承担这个责任的就是配置在 `PATH` 里的 **javac 编译器**。

但 HotSpot 并没有强制要求只能用 javac。只要编译结果符合 JVM 规范，虚拟机都认。另一个常见的前端编译器是内置在 Eclipse 中的 **ECJ**（Eclipse Compiler for Java）。和 javac 的全量编译不同，**ECJ 是增量式编译器**：

- 在 Eclipse 里按下 `Ctrl + S`，ECJ 只把未编译的部分逐行编译，而不是每次全量编译，所以响应更快，编译质量与 javac 大致相当。
- ECJ 既是 Eclipse 的默认前端编译器，**Tomcat 编译 JSP 时用的也是它**。它以 GPLv2 开源，可以下载源码二次开发。
- IDEA 默认用 javac，也可以配成 AspectJ 编译器 ajc。

前端编译器不直接涉及编译优化，优化细节交给 HotSpot 的 JIT 负责。

### 透过字节码指令看代码细节

几个经典问题：类文件结构有几个部分？字节码都有哪些？`Integer x = 5; int y = 5; x == y` 经过哪些步骤？

```java
public class IntegerTest {
    public static void main(String[] args) {
        Integer x = 5;      // 从缓冲区中取出
        int y = 5;          // 基本数据类型赋值
        System.out.println(x == y);   // true，拆箱

        Integer i1 = 10;
        Integer i2 = 10;
        System.out.println(i1 == i2); // true，都取自 IntegerCache

        Integer i3 = 128;
        Integer i4 = 128;
        System.out.println(i3 == i4); // false，超出缓存范围，新建了两个对象
    }
}
```

![IntegerTest 的执行结果](/imgs/jvm/class-file/1605527709366.png)

`IntegerCache` 的范围是 -128 到 127。在这个区间内 `valueOf` 返回缓存里的同一个对象，超出就 `new`。所以 `i1 == i2` 是 `true`，`i3 == i4` 是 `false`。`x == y` 是 `true`，因为和 `int` 比较时 `x` 会拆箱。

```java
public class StringTest {
    public static void main(String[] args) {
        String str = new String("hello") + new String("world");
        String str1 = "helloworld";
        System.out.println(str == str1);      // false

        String str2 = new String("helloworld");
        System.out.println(str == str2);      // false
    }
}
```

![StringTest 的执行结果](/imgs/jvm/class-file/1605529824899.png)

这两个 `false` 分别说明：运行期拼接的结果在堆上，不等于常量池里的字面量；`new String(...)` 永远产生新对象。

再一个是成员变量的赋值顺序：

```java
/**
 * 成员变量（非静态）的赋值过程：
 * 1. 默认初始化
 * 2. 显式初始化 / 代码块中初始化
 * 3. 构造器中初始化
 * 4. 有了对象之后，可以“对象.属性”或“对象.方法”的方式对成员变量赋值
 */
class Father {
    int x = 10;
    public Father() {
        this.print();
        x = 20;
    }
    public void print() {
        System.out.println("Father.x = " + x);
    }
}

class Son extends Father {
    int x = 30;
    public Son() {
        this.print();
        x = 40;
    }
    public void print() {
        System.out.println("Son.x = " + x);
    }
}

public class SonTest {
    public static void main(String[] args) {
        Father f = new Son();
        System.out.println(f.x);
    }
}
```

![SonTest 的执行结果](/imgs/jvm/class-file/1605533049976.png)

输出是 `Son.x = 0`、`Son.x = 30`、`20`。第一行 `0` 最反直觉：父类构造器里调用 `print()`，此时 `Son` 的实例变量还没完成显式初始化，所以读到的是零值。**构造器里调用可被子类重写的方法，是拿未初始化状态冒险**。

## 虚拟机的基石：Class 文件

### 字节码文件里是什么？

源码经过编译后生成字节码文件。字节码是一种二进制的类文件，内容是 **JVM 的指令**，而不是像 C/C++ 那样由编译器直接生成机器码。

### 什么是字节码指令（byte code）？

Java 虚拟机的指令由两部分构成：一个字节长度的、代表某种特定操作含义的**操作码（opcode）**，以及跟随其后零至多个代表操作所需参数的**操作数（operand）**。许多指令并不包含操作数，只有一个操作码。

![操作码与操作数](/imgs/jvm/class-file/v2-0445f37ea5695ccd38b7a68233921e93_720w.jpg)

### 如何解读二进制字节码？

方式一：一个字节一个字节地看。用 Notepad++ 装 HEX-Editor 插件，或者 Binary Viewer。

![十六进制视图](/imgs/jvm/class-file/v2-23742640d2ed8f04e975bdd616d063aa_720w.jpg)

方式二：用 `javap`，JDK 自带的反解析工具。

方式三：用 IDEA 插件 jclasslib，或 jclasslib bytecode viewer 客户端。

## Class 文件结构

任何一个 Class 文件都对应唯一一个类或接口的定义信息，但反过来，Class 文件不一定以磁盘文件形式存在——它是一组以 8 位字节为基础单位的**二进制流**。

Class 的结构不像 XML 那样有分隔符，所以数据项无论是字节顺序还是数量都被严格限定：哪个字节代表什么、长度多少、先后顺序如何，都不允许改变。它采用类似 C 语言结构体的方式存储，只有两种数据类型：

- **无符号数**：用 u1、u2、u4、u8 分别代表 1、2、4、8 个字节的无符号数，用来描述数字、索引引用、数量值，或按 UTF-8 编码构成的字符串值。
- **表**：由多个无符号数或其他表构成的复合数据类型，习惯以 `_info` 结尾。表没有固定长度，所以通常在前面加个数说明。

整个 Class 文件本质上就是一张表。

```java
public class Demo {
    private int num = 1;

    public int add() {
        num = num + 2;
        return num;
    }
}
```

![Demo 的字节码结构](/imgs/jvm/class-file/v2-0de1d0125d18fb8fd09b5bb8eb8ca0a3_720w.jpg)

换句话说，**充分理解每个字节码文件的细节，自己也能反编译出 Java 源码**。

Class 文件的基本结构在版本演进中保持稳定，总体分八个部分：

1. 魔数
2. Class 文件版本
3. 常量池
4. 访问标志
5. 类索引、父类索引、接口索引集合
6. 字段表集合
7. 方法表集合
8. 属性表集合

![Class 文件总体结构](/imgs/jvm/class-file/1605537998797.png)

展开成字段就是十二段，这是手写解析器时真正要逐个读的东西：

| 顺序 | 字段 | 长度 | 含义 |
| --- | --- | --- | --- |
| 1 | `magic` | u4 | 固定 `0xCAFEBABE` |
| 2 | `minor_version` | u2 | 副版本号，通常 0 |
| 3 | `major_version` | u2 | 主版本号，Java 25 为 69 |
| 4 | `constant_pool_count` | u2 | 常量池计数，**实际条目 = 计数 − 1** |
| 5 | `constant_pool[]` | 变长 | 常量池，见下一篇 |
| 6 | `access_flags` | u2 | 类或接口的访问标志 |
| 7 | `this_class` | u2 | 指向常量池的类名索引 |
| 8 | `super_class` | u2 | 父类索引，`Object` 为 0 |
| 9 | `interfaces[]` | u2 + 变长 | 实现的接口 |
| 10 | `fields[]` | u2 + 变长 | 字段表 |
| 11 | `methods[]` | u2 + 变长 | 方法表 |
| 12 | `attributes[]` | u2 + 变长 | 类级属性 |

![字段与长度对照](/imgs/jvm/class-file/image-20201206154351438.png)

### 魔数：Class 文件的标志

每个 Class 文件开头的 4 个字节称为**魔数**（Magic Number）。它唯一的作用是确定这个文件是否能被虚拟机接受为有效的 Class 文件，也就是 Class 文件的标识符。值固定为 `0xCAFEBABE`，不会改变。

如果不以 `0xCAFEBABE` 开头，虚拟机校验时会直接抛：

<div class="run-result">
<p>运行结果</p>
<pre><code>java.lang.ClassFormatError: Incompatible magic value 2026569402 in class file cn/icanci/Main</code></pre>
</div>

用魔数而不是扩展名识别，主要出于安全考虑——扩展名可以随意改。

### Class 文件版本号

紧跟魔数的 4 个字节是版本号。第 5、6 个字节是副版本号 `minor_version`，第 7、8 个字节是主版本号 `major_version`。若主版本为 M、副版本为 m，格式版本就是 M.m。

| 主版本（十进制） | 副版本（十进制） | 编译器版本 |
| --- | --- | --- |
| 45 | 3 | 1.1 |
| 46 | 0 | 1.2 |
| 47 | 0 | 1.3 |
| 48 | 0 | 1.4 |
| 49 | 0 | 1.5 |
| 50 | 0 | 1.6 |
| 51 | 0 | 1.7 |
| 52 | 0 | 1.8 |
| 53 | 0 | 1.9 |
| 54 | 0 | 1.10 |
| 55 | 0 | 1.11 |

这张表停在 JDK 11，继续往下就是每版本 +1：17 → 61、21 → 65、25 → 69、26 → 70、27 → 71。

Java 的版本号从 45 开始，JDK 1.1 之后每个大版本主版本号加 1。**高版本虚拟机可以执行低版本编译器生成的 Class 文件，低版本虚拟机不能执行高版本编译器生成的 Class 文件**，否则抛 `java.lang.UnsupportedClassVersionError`。这就是向下兼容。

实际开发中，开发环境和生产环境 JDK 版本不一致是这类问题最常见的成因。虚拟机版本为 1.k（k ≥ 2）时，对应的 Class 文件格式版本范围是 45.0 到 44+k.0，两端都含。

### 常量池：存放所有常量

常量池是 Class 文件中内容最丰富的区域之一，对字段和方法的解析起关键作用。随着虚拟机发展，常量池的内容也日渐丰富，可以说它是整个 Class 文件的基石。

![常量池的位置](/imgs/jvm/class-file/1605578864381.png)

版本号之后紧跟着常量池的数量和若干常量表项。常量数量不固定，所以入口先放一个 u2 类型的 `constant_pool_count`。和 Java 语言习惯不同，**这个计数从 1 而不是 0 开始**。

![计数器与表](/imgs/jvm/class-file/1605580054442.png)

Class 文件用"前置容量计数器 + 若干连续数据项"来描述常量池，这一系列连续数据称为常量池集合。

常量池表项存放编译期生成的各种**字面量**和**符号引用**，这部分内容在类加载后进入方法区的**运行时常量池**。

#### 常量池计数器

因为数量不固定，需要两个字节表示容量计数值。`constant_pool_count = 1` 表示常量池里有 0 个常量项。

Demo 的值是 `0x0016`，十进制 22，但实际只有 21 项常量，索引范围 1–21。

![常量池计数](/imgs/jvm/class-file/v2-4bb2c1d07c2d4f7b735bcbf27828e351_720w.png)

**为什么从 1 开始？** 因为第 0 项被空出来了，用于满足某些指向常量池的索引在特定情况下需要表达"不引用任何一个常量项"的含义，这种情况用索引 0 表示。`Object` 的 `super_class` 就是 0。

`Long` 和 `Double` 更麻烦：它们占**两个**槽位，第二个是空占位。所以常量池编号会从 `#24` 直接跳到 `#26`：

<div class="run-result">
<p>运行结果</p>
<pre><code>  #24 = Long               1234567890123l
  #26 = Utf8               PI</code></pre>
</div>

`#25` 不是丢了，是被 `#24` 占掉了。手写解析器时忘了这条，后面所有索引都会错位。

#### 常量池表

`constant_pool` 以 1 到 `constant_pool_count - 1` 为索引。主要存放两大类常量：**字面量**和**符号引用**。它包含 Class 文件结构及其子结构引用的所有字符串常量、类或接口名、字段名和其他常量。每一项的第一个字节是类型标记，称为 tag byte。

| 类型 | 标志 | 描述 |
| --- | --- | --- |
| `CONSTANT_Utf8_info` | 1 | UTF-8 编码的字符串 |
| `CONSTANT_Integer_info` | 3 | 整型字面量 |
| `CONSTANT_Float_info` | 4 | 浮点型字面量 |
| `CONSTANT_Long_info` | 5 | 长整型字面量 |
| `CONSTANT_Double_info` | 6 | 双精度浮点型字面量 |
| `CONSTANT_Class_info` | 7 | 类或接口的符号引用 |
| `CONSTANT_String_info` | 8 | 字符串类型字面量 |
| `CONSTANT_Fieldref_info` | 9 | 字段的符号引用 |
| `CONSTANT_Methodref_info` | 10 | 类中方法的符号引用 |
| `CONSTANT_InterfaceMethodref_info` | 11 | 接口中方法的符号引用 |
| `CONSTANT_NameAndType_info` | 12 | 字段或方法的符号引用 |
| `CONSTANT_MethodHandle_info` | 15 | 方法句柄 |
| `CONSTANT_MethodType_info` | 16 | 方法类型 |
| `CONSTANT_InvokeDynamic_info` | 18 | 动态方法调用点 |

14 种常量项、字面量与符号引用的分工、描述符规则，下一篇单独展开。

为什么必须要有常量池？因为 Java 代码在 javac 编译时并不像 C/C++ 那样有"连接"这一步，而是在**虚拟机加载 Class 文件时才进行动态链接**。也就是说，**Class 文件中不保存各个方法、字段的最终内存布局信息，这些符号引用不经过运行期转换无法得到真正的内存入口地址**。虚拟机运行时需要从常量池获得符号引用，再在类创建或运行时解析、翻译到具体内存地址。

```java
package com.atguigu.java1;

public class Demo {
    private int num = 1;

    public int add() {
        num = num + 2;
        return num;
    }
}
```

![Demo 的常量池](/imgs/jvm/class-file/image-20201206164356517.png)

![常量池中的符号引用](/imgs/jvm/class-file/image-20201206164421017.png)

### 访问标识

常量池之后是访问标记，两个字节，用于识别类或接口层次的访问信息：是类还是接口、是否 public、是否 abstract、是否是 final 等。

| 标志名称 | 标志值 | 含义 |
| --- | --- | --- |
| `ACC_PUBLIC` | 0x0001 | public 类型 |
| `ACC_FINAL` | 0x0010 | 声明为 final，只有类可以设置 |
| `ACC_SUPER` | 0x0020 | 允许使用 `invokespecial` 指令的新语义，JDK 1.0.2 之后默认为真 |
| `ACC_INTERFACE` | 0x0200 | 这是一个接口 |
| `ACC_ABSTRACT` | 0x0400 | abstract 类型，接口或抽象类为真 |
| `ACC_SYNTHETIC` | 0x1000 | 由编译器产生，没有源码对应 |
| `ACC_ANNOTATION` | 0x2000 | 这是一个注解 |
| `ACC_ENUM` | 0x4000 | 这是一个枚举 |

类的访问权限通常用 `ACC_` 开头的常量表示。每种类型通过设置 32 位中的特定位实现，比如 `public final` 的类就是 `ACC_PUBLIC | ACC_FINAL`。

![访问标识的位](/imgs/jvm/class-file/1605586506157.png)

几点补充：

1. 带 `ACC_INTERFACE` 的是接口而不是类；设了它必须同时设 `ACC_ABSTRACT`，且不能再设 `ACC_FINAL`、`ACC_SUPER` 或 `ACC_ENUM`。
2. `ACC_SUPER` 用于确定类或接口里 `invokespecial` 指令使用哪一种执行语义。针对 Java 虚拟机指令集的编译器都应当设置这个标志。
3. `ACC_SYNTHETIC` 意味着类或接口由编译器生成。
4. 注解类型必须设置 `ACC_ANNOTATION`，同时必须设置 `ACC_INTERFACE`。
5. `ACC_ENUM` 标明该类或其父类是枚举。
6. 表中没用到的位为未来扩充预留，编译器应设为 0，虚拟机实现应忽略。

![Demo 的访问标志](/imgs/jvm/class-file/image-20201206171741425.png)

`0x0021` 就是 `ACC_PUBLIC | ACC_SUPER`。注意 `ACC_SUPER` 和 `super` 关键字无关，它只是"调用父类方法时用新的 `invokespecial` 语义"，现代编译器一律设置，所以你在每个 class 文件里都能看到这一位。

### 类索引、父类索引、接口索引集合

访问标记之后指定该类的类别、父类类别和实现的接口：

| 长度 | 含义 |
| --- | --- |
| u2 | `this_class` |
| u2 | `super_class` |
| u2 | `interfaces_count` |
| u2 | `interfaces[interfaces_count]` |

这三项确定继承关系：

- **类索引**确定这个类的全限定名。值是常量池的有效索引，该处的成员必须是 `CONSTANT_Class_info`。
- **父类索引**确定父类的全限定名。Java 不支持多继承，所以父类只有一个；除了 `java.lang.Object` 之外所有类都有父类，父类索引都不为 0。父类不能是 final。
- **接口索引集合**描述实现了哪些接口，按 `implements`（接口则是 `extends`）后的顺序从左到右排列。每个成员都是 `CONSTANT_Class_info`，`interfaces[0]` 对应源码中最左边的接口。

![类索引与接口集合](/imgs/jvm/class-file/image-20201206171657938.png)

### 字段表集合

字段表描述接口或类中声明的变量，包括**类级变量和实例级变量**，但不包括方法内部、代码块内部声明的局部变量。

字段叫什么名字、是什么类型，都无法固定，只能引用常量池中的常量描述。字段表指向常量池索引集合，描述每个字段的完整信息：标识符、访问修饰符（public/private/protected）、是类变量还是实例变量（static）、是否是常量（final）等。

有两点要注意：

- 字段表**不会列出从父类或接口继承来的字段**，但可能列出源码里不存在的字段——比如内部类为了保持对外部类的访问，会自动添加指向外部类实例的字段。
- Java 语言里字段无法重载，两个字段即使类型、修饰符都相同，名字也必须不同；但在字节码里，**只要描述符不同，字段重名是合法的**。

字段计数器 `fields_count` 用两个字节表示当前字段表的成员个数。

![字段计数器](/imgs/jvm/class-file/image-20201206174404219.png)

每个成员都是 `field_info` 结构：

```text
field_info {
    u2 access_flags;
    u2 name_index;        // 指向常量池 Utf8，字段名
    u2 descriptor_index;  // 指向常量池 Utf8，类型描述符
    u2 attributes_count;
    attribute_info attributes[];
}
```

![字段表结构](/imgs/jvm/class-file/v2-06886c441727e52a481af6cecb633bff_720w.jpg)

一个字段的信息包括：作用域（public/private/protected）、是实例变量还是类变量（static）、可变性（final）、并发可见性（volatile）、可否序列化（transient）、数据类型、字段名称。这些修饰符都是布尔值，要么有，要么没有。

字段的访问标志：

| 标志名称 | 标志值 | 含义 |
| --- | --- | --- |
| `ACC_PUBLIC` | 0x0001 | 是否 public |
| `ACC_PRIVATE` | 0x0002 | 是否 private |
| `ACC_PROTECTED` | 0x0004 | 是否 protected |
| `ACC_STATIC` | 0x0008 | 是否 static |
| `ACC_FINAL` | 0x0010 | 是否 final |
| `ACC_VOLATILE` | 0x0040 | 是否 volatile |
| `ACC_TRANSIENT` | 0x0080 | 是否 transient |
| `ACC_SYNTHETIC` | 0x1000 | 是否由编译器自动产生 |
| `ACC_ENUM` | 0x4000 | 是否 enum |

![字段访问标志](/imgs/jvm/class-file/image-20201206181334002.png)

`name_index` 查常量池即得字段名：

![字段名索引](/imgs/jvm/class-file/image-20201206181455550.png)

`descriptor_index` 指向类型描述符，规则见下一篇：

![描述符索引](/imgs/jvm/class-file/v2-d7d35f547b45975fc53d2076e3758bf6_720w.jpg)

![描述符对应的类型](/imgs/jvm/class-file/image-20201206181540689.png)

字段还可以有属性，用来存额外信息，比如初始化值、注释。个数在 `attributes_count`，内容在 `attributes` 数组。以常量属性为例：

```text
ConstantValue_attribute {
    u2 attribute_name_index;
    u4 attribute_length;       // 常量属性恒为 2
    u2 constantvalue_index;    // 字段值在常量池中的索引
}
```

![常量属性](/imgs/jvm/class-file/image-20201206181725360.png)

### 方法表集合

`methods` 指向常量池索引集合，完整描述每个方法的签名。

- 每个 `method_info` 对应类或接口中的一个方法，包含访问修饰符、返回值类型、参数信息。
- 方法不是抽象的也不是 native 的，字节码里才会有方法体。
- 方法表只描述当前类或接口声明的方法，不含继承来的；但可能出现编译器自动添加的方法，最典型的是类/接口初始化方法 `<clinit>` 和实例初始化方法 `<init>`。

一个容易忽略的细节：Java 语言里重载要求简单名称相同、特征签名不同，而**返回值不参与特征签名**，所以不能只靠返回值不同重载。但在 Class 文件格式里，只要描述符不完全一致，两个方法就能共存——**字节码允许同名同参数、只有返回值不同的方法存在**，只是 javac 不会生成。

`methods_count` 表示方法表成员个数。

![方法计数器](/imgs/jvm/class-file/image-20201206183042533.png)

`method_info` 和 `field_info` 同构：

![方法表结构](/imgs/jvm/class-file/v2-30d0d5a3b050d47b0786f6ba113daf08_720w.jpg)

如果 `access_flags` 既没设 `ACC_NATIVE` 也没设 `ACC_ABSTRACT`，这个结构里就应包含实现该方法的全部字节码指令。

![方法表实例](/imgs/jvm/class-file/image-20201206183308943.png)

![方法表与 Code](/imgs/jvm/class-file/image-20201206193941148.png)

方法的访问标志与字段部分相同、部分不同：`0x0020` 在类上是 `ACC_SUPER`，在方法上是 `ACC_SYNCHRONIZED`；`0x0040` 在字段上是 `ACC_VOLATILE`，在方法上是 `ACC_BRIDGE`；`0x0080` 在字段上是 `ACC_TRANSIENT`，在方法上是 `ACC_VARARGS`。

![方法访问标志](/imgs/jvm/class-file/v2-9971e6286653bfc932306ef8c769f0fb_720w.jpg)

同一位置在不同表里含义完全不同，这是读字节码最容易混淆的地方：

| 位 | 类/接口 | 字段 | 方法 |
| --- | --- | --- | --- |
| `0x0001` | `ACC_PUBLIC` | `ACC_PUBLIC` | `ACC_PUBLIC` |
| `0x0002` | — | `ACC_PRIVATE` | `ACC_PRIVATE` |
| `0x0004` | — | `ACC_PROTECTED` | `ACC_PROTECTED` |
| `0x0008` | — | `ACC_STATIC` | `ACC_STATIC` |
| `0x0010` | `ACC_FINAL` | `ACC_FINAL` | `ACC_FINAL` |
| `0x0020` | `ACC_SUPER` | — | `ACC_SYNCHRONIZED` |
| `0x0040` | — | `ACC_VOLATILE` | `ACC_BRIDGE` |
| `0x0080` | — | `ACC_TRANSIENT` | `ACC_VARARGS` |
| `0x0100` | — | — | `ACC_NATIVE` |
| `0x0200` | `ACC_INTERFACE` | — | — |
| `0x0400` | `ACC_ABSTRACT` | — | `ACC_ABSTRACT` |
| `0x0800` | — | — | `ACC_STRICT` |
| `0x1000` | `ACC_SYNTHETIC` | `ACC_SYNTHETIC` | `ACC_SYNTHETIC` |
| `0x2000` | `ACC_ANNOTATION` | — | — |
| `0x4000` | `ACC_ENUM` | `ACC_ENUM` | — |

所以看到一个方法带 `0x0021`，那是"public 且 synchronized"，不是"public 且 super"。`ACC_STRICT` 从 JDK 17 起已无实际作用（JEP 306 恢复了一律严格浮点语义），只为兼容保留。

抽象方法和 native 方法没有 `Code` 属性，因为它们没有方法体。一个方法如果既不是 abstract 也不是 native，却找不到 `Code`，那这个文件是坏的。

### 属性表集合

方法表之后的属性表，指的是 Class 文件携带的**辅助信息**，比如源文件名称、任何带 `RetentionPolicy.CLASS` 或 `RUNTIME` 的注解。这类信息通常用于虚拟机的验证和运行，以及程序调试。

字段表、方法表也可以有自己的属性表，描述特定场景的信息。属性表的限制不那么严格：不要求严格顺序，只要不与已有属性名重复，任何编译器都可以写入自定义属性，虚拟机会忽略不认识的属性。

`attributes_count` 表示属性表成员个数，每一项都是 `attribute_info`。

#### 属性的通用格式

```text
attribute_info {
    u2 attribute_name_index;   // 常量池 Utf8，属性名
    u4 attribute_length;
    u1 info[attribute_length];
}
```

![属性的通用格式](/imgs/jvm/class-file/1605611379111.png)

只需说明属性名称和占用长度，具体内容由属性自己定义。

![结构示例](/imgs/jvm/class-file/image-20201206200416337.png)

![结构示例二](/imgs/jvm/class-file/image-20201206201141840.png)

#### 属性类型

属性有很多种，`Code` 只是其中之一。Java 8 里定义了 23 种属性，虚拟机预定义的常见属性如下：

![预定义属性表](/imgs/jvm/class-file/1605611596272.png)

![属性说明](/imgs/jvm/class-file/v2-95e9cd85f4712c900a7dea19b2c5bb6d_720w.jpg)

![属性说明二](/imgs/jvm/class-file/v2-889602c96b06d776ff42281c2104f261_720w.jpg)

`ConstantValue`、`Code`、`LineNumberTable`、`LocalVariableTable`、`Signature`、`SourceFile` 等关键属性的结构，下一篇逐个拆。

## 小结

这一篇讲的是 Class 文件的基本格式。

随着 Java 平台发展，Class 文件的内容一定会继续扩充，但基本格式和结构不会做重大调整。

从虚拟机角度看，通过 Class 文件，可以让更多计算机语言支持 Java 平台。所以 Class 文件结构不只是虚拟机的执行入口，更是 Java 生态圈的基础和核心。

手动解读字节码之后，才算真正理解它的构成和原理。实际工作中不必盯着十六进制看，下一篇用 `javap` 把这件事自动化。

## 这一篇的结论

- Class 文件是十二段顺序结构，没有分隔符，靠长度推进。
- 类名、字段名、方法签名都以常量池索引的形式存在，不直接写字符串。
- 字段表和方法表都是"访问标志 + 名字索引 + 描述符索引 + 属性"，方法多一个 `Code`。
- 访问标志的位含义按表区分，`0x0020` 在类上是 `ACC_SUPER`，在方法上是 `ACC_SYNCHRONIZED`。
- 属性表是唯一扩展点，行号、局部变量名、泛型签名、lambda 引导方法都在这里。
- 常量池索引从 1 开始，`Long`/`Double` 占两个槽位。
- `major_version` 是"能不能被这个虚拟机读"的硬门槛。
