---
title: 常量池、描述符与属性表
section: 类文件与字节码
order: 5
description: 类文件把所有名字和常量收进一张表，再用索引互相引用；这张表长什么样。
published: false
---

本文基于 **JDK 25 LTS** 的 HotSpot 与 JVMS 第 4 章。输出取自本机 `javac 17.0.17`，JDK 25 下结构一致，常量池条目顺序可能不同。

## 常量池是类文件的中枢

上一篇说过，class 文件里不直接写类名字符串，只写常量池下标。原因不难猜：一个类里 `java/lang/String` 可能出现几十次，直接写字符串既浪费空间，也没法在解析后复用。

常量池做了两件事，性质完全不同：

- **存常量**：字面量（字符串、整数、浮点）、`static final` 的初始值（`ConstantValue`）。
- **存符号引用**：类、字段、方法的名字与类型。这些引用在类加载的解析阶段会被换成指向内存的直接地址。

第二种才是关键。所谓"编译期不绑定地址"，具体就体现在这里：`.class` 里只有"我要调用 `java/util/List.iterator()` 这个方法"这种描述，究竟这个方法在内存哪个位置，要等虚拟机在运行时去找。

## 字面量与符号引用

常量池主要存放两大类常量：

| 常量 | 具体内容 |
| --- | --- |
| 字面量 | 文本字符串 |
| 字面量 | 声明为 final 的常量值 |
| 符号引用 | 类和接口的全限定名 |
| 符号引用 | 字段的名称和描述符 |
| 符号引用 | 方法的名称和描述符 |

**全限定名**：`com/atguigu/test/Demo` 就是类的全限定名，只是把包名的 `.` 换成 `/`。为了使连续的多个全限定名之间不混淆，使用时最后一般加一个 `;` 表示结束。

**简单名称**：没有类型和参数修饰的方法或字段名称。上例中 `add()` 方法和 `num` 字段的简单名称分别是 `add` 和 `num`。

**描述符**：用来描述字段的数据类型、方法的参数列表（数量、类型、顺序）和返回值。基本数据类型和 `void` 用一个大写字符表示，对象类型用 `L` 加全限定名表示。

![描述符与类型对应](/imgs/jvm/class-file/image-20201206160848815.png)

| 标志符 | 含义 |
| --- | --- |
| `B` | byte |
| `C` | char |
| `D` | double |
| `F` | float |
| `I` | int |
| `J` | long |
| `S` | short |
| `Z` | boolean |
| `V` | void |
| `L` | 对象类型，如 `Ljava/lang/Object;` |
| `[` | 数组，如 `double[][][]` 是 `[[[D` |

描述方法时按"先参数列表、后返回值"的顺序，参数放在一对小括号里。例如 `String toString()` 的描述符是 `()Ljava/lang/String;`，`int abc(int[] x, int y)` 是 `([II)I`。

对象类型写成 `L` + 全限定名（点换斜杠）+ `;`，数组在前加 `[`：`int[]` 是 `[I`，`String[][]` 是 `[[Ljava/lang/String;`。

方法描述符的更多例子：

| 方法签名 | 描述符 |
| --- | --- |
| `void main(String[])` | `([Ljava/lang/String;)V` |
| `int add(int, int)` | `(II)I` |
| `String describe(String)` | `(Ljava/lang/String;)Ljava/lang/String;` |
| `Object f(long, double)` | `(JD)Ljava/lang/Object;` |

`javap -s` 直接打印描述符，比自己数括号省事：

<div class="run-result">
<p>运行结果</p>
<pre><code>  private static final long BIG;
    descriptor: J
  private java.lang.String name;
    descriptor: Ljava/lang/String;
  public java.lang.String describe(java.lang.String);
    descriptor: (Ljava/lang/String;)Ljava/lang/String;</code></pre>
</div>

描述符不区分可见性，也不含泛型信息。`List<String>` 和 `List<Integer>` 的描述符都是 `Ljava/util/List;`——这是**类型擦除在文件层面的证据**。真实的泛型参数存在 `Signature` 属性里，只在编译期和反射时有用。

**符号引用与直接引用的区别**，在类加载一章会反复用到：

- **符号引用**以一组符号描述所引用的目标，符号可以是任何形式的字面量，只要使用时能无歧义地定位到目标即可。**符号引用与虚拟机实现的内存布局无关**，引用的目标并不一定已经加载到内存中。
- **直接引用**可以是直接指向目标的指针、相对偏移量，或能间接定位到目标的句柄。**直接引用与虚拟机实现的内存布局相关**，同一个符号引用在不同虚拟机实例上翻译出来的直接引用一般不同。有了直接引用，说明目标必定已经存在于内存中。

虚拟机在加载 Class 文件时才进行动态链接。也就是说，Class 文件中不会保存各个方法和字段的最终内存布局信息，这些符号引用不经过转换无法直接被虚拟机使用。运行时需要从常量池获得符号引用，再在解析阶段替换为直接引用，翻译到具体的内存地址。

## 十四种常量项

常量池每个条目的第一个字节是 tag，决定后面怎么读：

| tag | 类型 | 内容 | 说明 |
| --- | --- | --- | --- |
| 1 | `Utf8` | 长度 + MUTF-8 字节 | 所有名字和描述符的最终载体 |
| 3 | `Integer` | u4 | int 常量 |
| 4 | `Float` | u4 | float 常量 |
| 5 | `Long` | u8 | **占两个槽位** |
| 6 | `Double` | u8 | **占两个槽位** |
| 7 | `Class` | u2 → Utf8 | 类或接口 |
| 8 | `String` | u2 → Utf8 | 字符串字面量的引用 |
| 9 | `Fieldref` | u2 + u2 | 字段引用：类 + NameAndType |
| 10 | `Methodref` | u2 + u2 | 方法引用 |
| 11 | `InterfaceMethodref` | u2 + u2 | 接口方法引用 |
| 12 | `NameAndType` | u2 + u2 | 名字 + 描述符 |
| 15 | `MethodHandle` | u1 + u2 | 方法句柄，给 `invokedynamic` 用 |
| 16 | `MethodType` | u2 → Utf8 | 方法类型描述符 |
| 17 | `Dynamic` | u2 + u2 | 动态计算常量（JDK 11+） |
| 18 | `InvokeDynamic` | u2 + u2 | 动态调用点，lambda 与字符串拼接的落点 |
| 19 | `Module` | u2 → Utf8 | 模块（`module-info.class`） |
| 20 | `Package` | u2 → Utf8 | 包 |

tag `2`（Unicode 字符串）早已废弃，`13`、`14` 从未使用。看到不在这张表里的 tag，说明文件损坏或版本不认识。

原稿讲的是 JDK 7 之后的 14 种，因为当时 `Dynamic`、`Module`、`Package` 还没出现。今天完整的表是上面这 17 种。

![14 种常量项的结构](/imgs/jvm/class-file/1598773300484.png)

![常量项结构续表](/imgs/jvm/class-file/1598773308492.png)

逐个看这些结构的职责：

- `CONSTANT_Class_info` 表示类或接口。
- `CONSTANT_Fieldref_info`、`CONSTANT_Methodref_info`、`CONSTANT_InterfaceMethodref_info` 分别表示字段、方法、接口方法。
- `CONSTANT_String_info` 表示 String 类型的常量对象。
- `CONSTANT_Integer_info` 和 `CONSTANT_Float_info` 表示 4 字节（int、float）数值常量。
- `CONSTANT_Long_info` 和 `CONSTANT_Double_info` 表示 8 字节（long、double）数值常量。
- `CONSTANT_NameAndType_info` 表示字段或方法，但和上面三个不同，它**不指明所属的类或接口**。
- `CONSTANT_Utf8_info` 表示字符常量的值。
- `CONSTANT_MethodHandle_info` 表示方法句柄。
- `CONSTANT_MethodType_info` 表示方法类型。
- `CONSTANT_InvokeDynamic_info` 表示 `invokedynamic` 指令用到的引导方法、动态调用名称、参数和返回类型，还可以给引导方法传入一系列静态参数常量。

标志为 15、16、18 的三项是用来支持动态语言调用的，JDK 7 才加入。

14 种结构有两个共同点：

1. 每个表的第一位都是 u1 类型的标志位（tag），代表当前常量项用的是哪种表结构。
2. 其中 13 种占用的字节是固定的，**只有 `CONSTANT_Utf8_info` 长度不固定**，大小由 `length` 决定。因为常量池最终存的是字面量和符号引用，这些内容都是字符串，字符串多长要写完程序才知道——类名可长可短，编译前无法确定，编译后用 UTF-8 编码才能算出长度。

`CONSTANT_Utf8_info` 使用的是**改进过的 UTF-8 编码**，用来存文字字符串、类和接口的全限定名、字段或方法的简单名称以及描述符。

## 一条引用链要读三层

真实输出比任何示意图都清楚。一个只有 `new Object()` 的类，常量池前六项是这样的：

<div class="run-result">
<p>运行结果</p>
<pre><code>   #1 = Methodref          #2.#3      // java/lang/Object."&lt;init&gt;":()V
   #2 = Class              #4         // java/lang/Object
   #3 = NameAndType        #5:#6      // "&lt;init&gt;":()V
   #4 = Utf8               java/lang/Object
   #5 = Utf8               &lt;init&gt;
   #6 = Utf8               ()V</code></pre>
</div>

读法是从下往上理解：`#1` 是"方法引用"，指向 `#2`（哪个类）和 `#3`（什么名字、什么签名）；`#3` 再拆成 `#5` 名字和 `#6` 描述符；真正的字符串在 `#4`、`#5`、`#6` 里，全是 `Utf8`。

所以"调用父类构造器"这句话，在文件里是三级索引：`Methodref → Class + NameAndType → Utf8`。解析阶段要做的事，就是把这三级拆完，找到 `Object.<init>` 的真实入口地址。

同一个 `java/lang/Object` 字符串只存一份 `Utf8`，其他条目都指向它。这就是常量池省空间的方式。

## Long 和 Double 的双槽

`Long` 与 `Double` 各占两个常量池槽位，第二个是空占位。真实输出里会看到编号跳号：

<div class="run-result">
<p>运行结果</p>
<pre><code>  #23 = Utf8               ConstantValue
  #24 = Long               1234567890123l
  #26 = Utf8               PI
  #27 = Utf8               D
  #28 = Double             3.14159d
  #30 = Utf8               Code</code></pre>
</div>

`#25` 被 `#24` 占掉了，`#29` 被 `#28` 占掉了。规范里明确：如果一个 `CONSTANT_Long_info` 或 `CONSTANT_Double_info` 位于索引 n，则下一个可用项的索引是 n+2，索引 n+1 的项仍然有效但必须视为不可用。

这不是编译器偷懒，而是规范为了让 `ldc2_w` 这类"取 8 字节常量"的指令能直接按索引寻址、保证地址对齐。写解析器或者用 ASM 改字节码时，忘记这条会导致后面所有索引错位，而且错得很隐蔽：前半段能正常读，读到 `Long` 之后才开始乱。

## 属性表里藏着语言的演变

属性是 class 文件唯一可扩展的部分，新版 Java 加特性基本都在这里加属性，而不用改文件主结构。先看几个原稿里给出的完整结构。

**`ConstantValue`**：常量字段的值，位于 `field_info` 的属性表中。

```text
ConstantValue_attribute {
    u2 attribute_name_index;
    u4 attribute_length;       // 恒为 2
    u2 constantvalue_index;    // 字段值在常量池中的索引
}
```

如果值是 long 型，常量池中对应的就是 `CONSTANT_Long`。

**`Deprecated`**：标记已废弃，只有名字和长度两项，没有内容。

```text
Deprecated_attribute {
    u2 attribute_name_index;
    u4 attribute_length;
}
```

**`Code`**：存放方法体里的代码。并非所有方法都有它——接口方法和抽象方法没有方法体，也就没有 `Code`。

![Code 属性结构](/imgs/jvm/class-file/v2-752b95f25b013182ec6ea913d25c7427_720w.jpg)

前两项和通用属性表一致，后面是自定义结构：

```text
Code_attribute {
    u2 max_stack;             // 操作数栈最大深度
    u2 max_locals;            // 局部变量表槽位数
    u4 code_length;
    u1 code[code_length];     // 字节码
    u2 exception_table_length;
    exception_entry exception_table[];
    u2 attributes_count;
    attribute_info attributes[];   // LineNumberTable / LocalVariableTable / StackMapTable
}
```

`javap -c` 里每段代码开头的 `stack=3, locals=2, args_size=2` 就来自这里。`max_stack` 和 `max_locals` 是编译器算好的，虚拟机按这两个值分配栈帧，运行期不再扩张——所以深递归会直接抛 `StackOverflowError`，而不是"动态扩容"。

**`InnerClasses`**：为了支持内部类和内部接口而引入（JDK 1.1），位于 ClassFile 的属性表中。如果类 C 的常量池中包含某个 `CONSTANT_Class_info` 成员，且该成员表示的类或接口不属于任何一个包，那么 C 的属性表中就必须含有对应的 `InnerClasses` 属性。

**`LineNumberTable`**：可选变长属性，位于 `Code` 的属性表，**描述源码行号与字节码行号之间的对应关系**，调试时用来定位代码执行到第几行。

```text
LineNumberTable_attribute {
    u2 attribute_name_index;
    u4 attribute_length;
    u2 line_number_table_length;
    {
        u2 start_pc;       // 字节码行号
        u2 line_number;    // 源码行号
    } line_number_table[line_number_table_length];
}
```

它可以按任意顺序出现，多个 `LineNumberTable` 也可以共同表示一个行号，不需要与源文件行一一对应。

**`LocalVariableTable`**：可选变长属性，位于 `Code` 的属性表，**调试器用来确定方法执行过程中局部变量的信息**。每个局部变量最多只能有一个。

```text
LocalVariableTable_attribute {
    u2 attribute_name_index;
    u4 attribute_length;
    u2 local_variable_table_length;
    {
        u2 start_pc;        // 生命周期起始偏移
        u2 length;          // 生命周期长度
        u2 name_index;      // 变量名
        u2 descriptor_index;// 类型描述符
        u2 index;           // 槽位，可复用
    } local_variable_table[local_variable_table_length];
}
```

`start_pc + length` 是这个变量在字节码中的生命周期范围，`this` 通常从 0 到方法结束；`index` 是槽位，**槽位可复用**——两个作用域不重叠的局部变量会占同一个槽。

**`Signature`**：可选定长属性，位于 ClassFile、`field_info` 或 `method_info` 的属性表。任何类、接口、初始化方法或成员的泛型签名如果包含类型变量或参数化类型，`Signature` 就会记录泛型签名信息。

**`SourceFile`**：长度固定 8 个字节，记录源文件名，异常栈里显示的文件名就来自它。

![SourceFile 属性](/imgs/jvm/class-file/v2-c30bae49f8848dedd77b4736e4074c58_720w.jpg)

预定义属性有二十多个，领会上面几个的精髓，其他属性的解读大同小异。

再看几个和日常排查关系最大的现代属性：

- **`StackMapTable`**——JDK 6 起必需，记录每个跳转目标处的局部变量与操作数栈类型，供验证阶段做一次线性扫描就能确认类型安全，不必再做数据流分析。它由编译器生成，手写字节码时最容易出错的地方就是忘更新它。
- **`BootstrapMethods`**——`invokedynamic` 的引导方法表。文件尾部会看到：

<div class="run-result">
<p>运行结果</p>
<pre><code>BootstrapMethods:
  0: #37 REF_invokeStatic java/lang/invoke/StringConcatFactory.makeConcatWithConstants:(...)
    Method arguments:
      #43 \u0001\u0001\u0001</code></pre>
</div>

那个 `\u0001\u0001\u0001` 是**拼接配方**（recipe）：`\u0001` 是占位符，三个占位符表示"把三个参数按顺序填进来"。所以 `prefix + name + count` 在 JDK 9 之后不再是 `StringBuilder` 的 `append` 链，而是一条 `invokedynamic` 加一份配方。

这一点是版本分水岭：**JDK 8 里字符串拼接编译成 `new StringBuilder().append(...).toString()`，JDK 9 起变成 `invokedynamic`**（JEP 280）。拿 JDK 8 的字节码讲义去读 JDK 25 的产物，会在拼接方法上完全对不上。

- **`NestHost` / `NestMembers`**——JDK 11 起嵌套类直接互访私有成员，不再生成 `access$000` 那种合成方法。
- **`Record`**、**`PermittedSubclasses`**——record 与 sealed 类的元数据。

它们共同说明一件事：**新语法大多不新增指令，只往属性表里加一项**。

## 这一篇的结论

- 常量池同时承担"字面量仓库"和"符号引用表"两个角色，类文件里所有名字都以索引形式出现。
- 一条方法引用要读三层：`Methodref → Class + NameAndType → Utf8`。
- `Long`、`Double` 各占两个槽位，编号会跳号。
- 描述符是无分隔符的类型编码，泛型信息不在其中，擦除在文件层就完成了。
- 新版 Java 的语法糖多半落在属性表里：字符串拼接靠 `BootstrapMethods` 的配方，嵌套类互访靠 `NestHost`。
- `StackMapTable` 是手写字节码时最先崩的地方。
