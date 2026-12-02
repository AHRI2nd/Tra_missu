import random
cnt=0
a=random.randint(1, 100)
print('=====숫자 열 고개=====')
print('1부터 100까지 수를 고르세요')
s=0
while s <= 10:
    b=int(input(f'{s}시도 / 수 입력: '))
    cnt += 1
    s += 1
    if b == a :
        print('정답입니다')
        print('시도 횟수: ', cnt )
        break
    elif b > a:
        print('입력한 수가 더 큽니다')
    else:
        print('입력한 수가 더 작습니다')